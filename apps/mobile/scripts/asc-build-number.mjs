#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

function usage() {
  throw new Error("Usage: asc-build-number.mjs [--build-number <digits>]");
}

let manualBuildNumber;
const args = process.argv.slice(2);
if (args.length > 0) {
  if (args.length === 2 && args[0] === "--build-number" && /^\d+$/.test(args[1])) {
    manualBuildNumber = args[1];
  } else {
    usage();
  }
}

const requiredEnv = [
  "ASC_KEY_ID",
  "ASC_ISSUER_ID",
  "ASC_KEY_PATH",
  "ASC_APP_ID",
  "BUNDLE_ID",
  "T3CODE_IOS_APPLE_TEAM_ID",
];
const missing = requiredEnv.filter((name) => !process.env[name]?.trim());
if (missing.length > 0) {
  throw new Error(`Missing required environment: ${missing.join(", ")}`);
}

const keyId = process.env.ASC_KEY_ID.trim();
const issuerId = process.env.ASC_ISSUER_ID.trim();
const keyPath = process.env.ASC_KEY_PATH;
const expectedAppId = process.env.ASC_APP_ID.trim();
const bundleId = process.env.BUNDLE_ID.trim();
const teamId = process.env.T3CODE_IOS_APPLE_TEAM_ID.trim();
if (!/^[A-Z0-9]{10}$/.test(teamId)) {
  throw new Error("T3CODE_IOS_APPLE_TEAM_ID must be a 10-character Apple Team ID.");
}

let privateKey;
try {
  privateKey = NodeCrypto.createPrivateKey(NodeFS.readFileSync(keyPath, "utf8"));
} catch {
  throw new Error(
    "ASC_API_KEY_P8 could not be parsed as a PEM private key. Paste the complete AuthKey .p8 contents, including the BEGIN and END lines, into the repository secret.",
  );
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

function responseErrorText(body, fallback) {
  const errors = body?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    return errors
      .map((error) => [error.status, error.title, error.detail].filter(Boolean).join(" "))
      .join("; ")
      .slice(0, 500);
  }
  return fallback.slice(0, 500);
}

async function ascGet(pathOrUrl) {
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${apiBase}${pathOrUrl}`;
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    throw new Error(
      `App Store Connect API request failed with HTTP ${response.status}: ${responseErrorText(body, text)}`,
    );
  }
  return body;
}

async function ascGetAll(pathOrUrl) {
  const resources = [];
  let nextPage = pathOrUrl;
  let pageCount = 0;
  while (nextPage) {
    pageCount += 1;
    if (pageCount > 20) {
      throw new Error("Stopped after 20 App Store Connect signing-preflight pages.");
    }
    const page = await ascGet(nextPage);
    if (!Array.isArray(page?.data)) {
      throw new Error("App Store Connect signing preflight returned a malformed page.");
    }
    resources.push(...page.data);
    nextPage = page?.links?.next ?? null;
  }
  return resources;
}

function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wildcardMatch(pattern, value) {
  if (typeof pattern !== "string" || typeof value !== "string") {
    return pattern === value;
  }
  const source = pattern.split("*").map(escapeRegex).join(".*");
  return new RegExp(`^${source}$`).test(value);
}

function profileAllows(profileValue, expectedValue) {
  if (Array.isArray(expectedValue)) {
    return expectedValue.every((item) => profileAllows(profileValue, item));
  }
  return asArray(profileValue).some((candidate) => {
    if (typeof candidate === "string" && typeof expectedValue === "string") {
      return wildcardMatch(candidate, expectedValue);
    }
    return typeof candidate === typeof expectedValue && candidate === expectedValue;
  });
}

function decodeProvisioningProfile(profileContent, profileLabel) {
  const cms = Buffer.from(profileContent, "base64");
  if (cms.length === 0) {
    throw new Error(`${profileLabel} has empty profileContent`);
  }

  let plistXml;
  try {
    plistXml = NodeChildProcess.execFileSync("/usr/bin/security", ["cms", "-D"], {
      input: cms,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    throw new Error(`${profileLabel} could not be decoded by security cms`);
  }

  function extractJson(key) {
    try {
      const output = NodeChildProcess.execFileSync(
        "/usr/bin/plutil",
        ["-extract", key, "json", "-o", "-", "-"],
        {
          input: plistXml,
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      return JSON.parse(output);
    } catch {
      throw new Error(`${profileLabel} decoded plist is missing or cannot encode ${key}`);
    }
  }

  return {
    Entitlements: extractJson("Entitlements"),
    TeamIdentifier: extractJson("TeamIdentifier"),
    ApplicationIdentifierPrefix: extractJson("ApplicationIdentifierPrefix"),
  };
}

const appGroupId = `group.${bundleId}`;
const requiredDomains = [
  "applinks:clerk.t3.codes",
  "webcredentials:clerk.t3.codes",
  "applinks:app.t3.codes",
];
const signingTargets = [
  {
    identifier: bundleId,
    kind: "main app",
    capabilities: ["APP_GROUPS", "ASSOCIATED_DOMAINS", "APPLE_ID_AUTH", "PUSH_NOTIFICATIONS"],
  },
  {
    identifier: `${bundleId}.widgets`,
    kind: "widgets extension",
    capabilities: ["APP_GROUPS"],
  },
  {
    identifier: `${bundleId}.sharing`,
    kind: "share extension",
    capabilities: ["APP_GROUPS"],
  },
];

function profileIsActiveAppStoreProfile(profile) {
  const attributes = profile?.attributes ?? {};
  if (attributes.profileType !== "IOS_APP_STORE" || attributes.profileState !== "ACTIVE") {
    return false;
  }
  const expiration = Date.parse(attributes.expirationDate ?? "");
  return Number.isFinite(expiration) && expiration > Date.now();
}

function validateProfileForTarget(profile, target) {
  const attributes = profile?.attributes ?? {};
  const profileLabel = attributes.name ?? profile?.id ?? "unnamed profile";
  let decodedProfile;
  try {
    decodedProfile = decodeProvisioningProfile(attributes.profileContent ?? "", profileLabel);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }

  const entitlements = decodedProfile?.Entitlements;
  if (!entitlements || typeof entitlements !== "object" || Array.isArray(entitlements)) {
    return [`${profileLabel} has no entitlements`];
  }

  const problems = [];
  if (!asArray(decodedProfile.TeamIdentifier).includes(teamId)) {
    problems.push(
      `team identifiers ${JSON.stringify(decodedProfile.TeamIdentifier)} do not include ${teamId}`,
    );
  }
  if (entitlements["get-task-allow"] !== false) {
    problems.push(
      `get-task-allow is ${JSON.stringify(entitlements["get-task-allow"])}, expected false`,
    );
  }

  const prefixes = asArray(decodedProfile.ApplicationIdentifierPrefix).filter(
    (prefix) => typeof prefix === "string" && prefix.length > 0,
  );
  const applicationIdentifierCandidates = (prefixes.length > 0 ? prefixes : [teamId]).map(
    (prefix) => `${prefix}.${target.identifier}`,
  );
  const applicationIdentifier = applicationIdentifierCandidates.find((candidate) =>
    profileAllows(entitlements["application-identifier"], candidate),
  );
  if (!applicationIdentifier) {
    problems.push(
      `application-identifier ${JSON.stringify(entitlements["application-identifier"])} does not authorize ${target.identifier}`,
    );
  }

  if (!asArray(entitlements["com.apple.security.application-groups"]).includes(appGroupId)) {
    problems.push(
      `app groups ${JSON.stringify(entitlements["com.apple.security.application-groups"])} do not include ${appGroupId}`,
    );
  }

  if (target.kind === "main app") {
    const keychainSubject = applicationIdentifier ?? applicationIdentifierCandidates[0];
    if (!profileAllows(entitlements["keychain-access-groups"], keychainSubject)) {
      problems.push(
        `keychain access groups ${JSON.stringify(entitlements["keychain-access-groups"])} do not authorize ${keychainSubject}`,
      );
    }
    if (!asArray(entitlements["com.apple.developer.applesignin"]).includes("Default")) {
      problems.push("Sign in with Apple is missing the Default value");
    }
    for (const domain of requiredDomains) {
      if (!profileAllows(entitlements["com.apple.developer.associated-domains"], domain)) {
        problems.push(
          `associated domains ${JSON.stringify(entitlements["com.apple.developer.associated-domains"])} do not authorize ${domain}`,
        );
      }
    }
    if (entitlements["aps-environment"] !== "production") {
      problems.push(
        `aps-environment is ${JSON.stringify(entitlements["aps-environment"])}, expected production`,
      );
    }
  }

  return problems.map((problem) => `${profileLabel}: ${problem}`);
}

async function findBundleId(identifier) {
  const query = new URLSearchParams({
    "filter[identifier]": identifier,
    "fields[bundleIds]": "identifier,name,platform,seedId",
    limit: "10",
  });
  const response = await ascGet(`/v1/bundleIds?${query}`);
  const matches = response?.data;
  if (!Array.isArray(matches)) {
    throw new Error(`App Store Connect returned a malformed bundle ID response for ${identifier}.`);
  }
  const exactMatches = matches.filter((match) => match?.attributes?.identifier === identifier);
  if (exactMatches.length === 0) return null;
  if (exactMatches.length !== 1) {
    throw new Error(
      `Expected exactly one App ID resource for ${identifier}; received ${exactMatches.length}.`,
    );
  }
  return exactMatches[0];
}

async function signingTargetProblems(target) {
  const bundleIdResource = await findBundleId(target.identifier);
  if (!bundleIdResource) {
    return [`${target.identifier}: App ID is not registered`];
  }

  const problems = [];
  const capabilitiesQuery = new URLSearchParams({
    "fields[bundleIdCapabilities]": "capabilityType,settings",
  });
  const capabilities = await ascGetAll(
    `/v1/bundleIds/${bundleIdResource.id}/bundleIdCapabilities?${capabilitiesQuery}`,
  );
  const capabilityTypes = new Set(
    capabilities.map((capability) => capability?.attributes?.capabilityType).filter(Boolean),
  );
  const missingCapabilities = target.capabilities.filter(
    (capability) => !capabilityTypes.has(capability),
  );
  if (missingCapabilities.length > 0) {
    problems.push(`${target.identifier}: missing capabilities ${missingCapabilities.join(", ")}`);
  }

  const profilesQuery = new URLSearchParams({
    "fields[profiles]": "name,platform,profileType,profileState,profileContent,uuid,expirationDate",
  });
  const profiles = await ascGetAll(
    `/v1/bundleIds/${bundleIdResource.id}/profiles?${profilesQuery}`,
  );
  const activeProfiles = profiles.filter(profileIsActiveAppStoreProfile);
  if (activeProfiles.length === 0) {
    problems.push(`${target.identifier}: no active iOS App Store provisioning profile exists`);
    return problems;
  }

  const invalidDetails = [];
  const validProfile = activeProfiles.find((profile) => {
    const profileProblems = validateProfileForTarget(profile, target);
    if (profileProblems.length === 0) return true;
    invalidDetails.push(...profileProblems);
    return false;
  });
  if (!validProfile) {
    const details = invalidDetails.slice(0, 3).join("; ");
    problems.push(
      `${target.identifier}: no active iOS App Store provisioning profile authorizes the required entitlements${details ? ` (${details})` : ""}`,
    );
  }

  return problems;
}

function signingPreflightError(problems) {
  const targetIds = signingTargets.map((target) => target.identifier).join(", ");
  return new Error(
    [
      "App Store Connect signing preflight failed:",
      ...problems.map((problem) => `- ${problem}`),
      "",
      "One-time remediation in the Apple Developer portal. The public App Store Connect API cannot attach an App Group to an App ID, so the Admin API key cannot bootstrap this state:",
      `1. Register ${appGroupId} under Certificates, Identifiers & Profiles → Identifiers → App Groups.`,
      `2. For each App ID (${targetIds}), enable App Groups, open its Configure/Edit panel, explicitly select ${appGroupId}, and save.`,
      `3. On ${bundleId}, enable Push Notifications, Associated Domains, and Sign in with Apple.`,
      "4. Create or regenerate active iOS App Store provisioning profiles for all three App IDs after saving those associations, then rerun this workflow.",
      "See apps/mobile/docs/testflight-fork.md#one-time-apple-signing-setup.",
    ].join("\n"),
  );
}

async function verifySigningPreflight() {
  const problems = [];
  for (const target of signingTargets) {
    problems.push(...(await signingTargetProblems(target)));
  }
  if (problems.length > 0) {
    throw signingPreflightError(problems);
  }
  console.error(
    `Signing preflight passed for ${signingTargets.map((target) => target.identifier).join(", ")}.`,
  );
}

const appQuery = new URLSearchParams({
  "filter[bundleId]": bundleId,
  "fields[apps]": "bundleId,name",
});
const appsResponse = await ascGet(`/v1/apps?${appQuery}`);
const apps = appsResponse?.data;
if (!Array.isArray(apps) || apps.length !== 1) {
  throw new Error(
    `Expected exactly one App Store Connect app for ${bundleId}; received ${Array.isArray(apps) ? apps.length : 0}.`,
  );
}

const app = apps[0];
if (app.id !== expectedAppId) {
  throw new Error(
    `${bundleId} resolves to App Store Connect app id ${app.id}, not the configured app id ${expectedAppId}.`,
  );
}

const appName = app.attributes?.name ?? "unknown name";
console.error(`App Store Connect app ${expectedAppId} (${appName}) matches ${bundleId}.`);

await verifySigningPreflight();

if (manualBuildNumber) {
  console.log(manualBuildNumber);
  process.exit(0);
}

let maxBuildNumber = 0;
let buildCount = 0;
let pageCount = 0;
let nextPage = `/v1/builds?${new URLSearchParams({
  "filter[app]": expectedAppId,
  "fields[builds]": "version",
  limit: "200",
})}`;

while (nextPage) {
  pageCount += 1;
  if (pageCount > 100) {
    throw new Error(
      "Stopped after 100 App Store Connect build pages; pass --build-number explicitly.",
    );
  }
  const page = await ascGet(nextPage);
  for (const build of page?.data ?? []) {
    buildCount += 1;
    const version = String(build?.attributes?.version ?? "");
    const match = /^(\d+)/.exec(version);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isSafeInteger(value)) {
      maxBuildNumber = Math.max(maxBuildNumber, value);
    }
  }
  nextPage = page?.links?.next ?? null;
}

const nextBuildNumber = maxBuildNumber + 1;
console.error(
  `Examined ${buildCount} existing builds; highest numeric build ${maxBuildNumber}, next ${nextBuildNumber}.`,
);
console.log(String(nextBuildNumber));
