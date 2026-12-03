#!/usr/bin/env node

// Cloud-managed signing orphans one development certificate per run and Apple
// caps certificates per type. Cleanup deletes only certs absent from the
// pre-archive snapshot and warns instead of failing the build.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

function usage() {
  throw new Error("Usage: asc-dev-cert-guard.mjs <snapshot|cleanup> <snapshot-file>");
}

const args = process.argv.slice(2);
if (args.length !== 2 || (args[0] !== "snapshot" && args[0] !== "cleanup")) {
  usage();
}
const command = args[0];
const snapshotPath = args[1];

const requiredEnv = ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_PATH"];
const missing = requiredEnv.filter((name) => !process.env[name]?.trim());
if (missing.length > 0) {
  throw new Error(`Missing required environment: ${missing.join(", ")}`);
}

const keyId = process.env.ASC_KEY_ID.trim();
const issuerId = process.env.ASC_ISSUER_ID.trim();
const keyPath = process.env.ASC_KEY_PATH;

let privateKey;
try {
  privateKey = NodeCrypto.createPrivateKey(NodeFS.readFileSync(keyPath, "utf8"));
} catch {
  throw new Error("ASC key material is missing or unreadable; cannot guard certificates.");
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function appStoreConnectToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: issuerId,
      iat: now,
      exp: now + 15 * 60,
      aud: "appstoreconnect-v1",
    }),
  );
  const unsigned = `${header}.${payload}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${unsigned}.${signature.toString("base64url")}`;
}

const token = appStoreConnectToken();
const apiBase = "https://api.appstoreconnect.apple.com";

function warn(message) {
  console.log(`::warning::${message}`);
}

async function ascRequest(method, pathOrUrl) {
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${apiBase}${pathOrUrl}`;
  const response = await fetch(url, {
    method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
  });
  if (response.status === 204) return { status: 204 };
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const detail = Array.isArray(body?.errors)
      ? body.errors
          .map((error) => [error.status, error.title, error.detail].filter(Boolean).join(" "))
          .join("; ")
          .slice(0, 300)
      : text.slice(0, 300);
    const error = new Error(`HTTP ${response.status}: ${detail}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

async function listDevelopmentCertificates() {
  const certificates = [];
  let nextPage = "/v1/certificates?filter[certificateType]=DEVELOPMENT,IOS_DEVELOPMENT&limit=200";
  let pageCount = 0;
  while (nextPage) {
    pageCount += 1;
    if (pageCount > 10) {
      throw new Error("Stopped after 10 App Store Connect certificate pages.");
    }
    const page = await ascRequest("GET", nextPage);
    if (!Array.isArray(page?.data)) {
      throw new Error("App Store Connect certificate listing returned a malformed page.");
    }
    certificates.push(...page.data);
    nextPage = page?.links?.next ?? null;
  }
  return certificates;
}

if (command === "snapshot") {
  const certificates = await listDevelopmentCertificates();
  const ids = certificates.map((certificate) => certificate.id).sort();
  NodeFS.writeFileSync(snapshotPath, `${ids.join("\n")}\n`, "utf8");
  console.log(`Snapshotted ${ids.length} development certificate(s).`);
} else {
  let baseline;
  try {
    baseline = new Set(
      NodeFS.readFileSync(snapshotPath, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
  } catch {
    throw new Error(`Certificate snapshot ${snapshotPath} is missing or unreadable.`);
  }

  let certificates;
  try {
    certificates = await listDevelopmentCertificates();
  } catch (error) {
    warn(`Could not list development certificates for cleanup: ${error.message}`);
    process.exit(0);
  }

  const leaked = certificates.filter((certificate) => !baseline.has(certificate.id));
  if (leaked.length === 0) {
    console.log("No run-scoped development certificates leaked.");
    process.exit(0);
  }

  let failures = 0;
  for (const certificate of leaked) {
    const label = [certificate.attributes?.certificateType, certificate.attributes?.serialNumber]
      .filter(Boolean)
      .join(" ");
    try {
      await ascRequest("DELETE", `/v1/certificates/${certificate.id}`);
      console.log(`Deleted run-scoped development certificate ${label} (${certificate.id}).`);
    } catch (error) {
      if (error.status === 404) {
        console.log(`Development certificate ${certificate.id} already gone.`);
        continue;
      }
      failures += 1;
      warn(`Could not delete development certificate ${label}: ${error.message}`);
    }
  }
  if (failures > 0) {
    warn(
      `${failures} development certificate(s) could not be deleted; Apple's certificate cap may be reached again after enough runs.`,
    );
  }
}
