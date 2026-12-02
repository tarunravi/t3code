import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";
import {
  PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  ProviderCredentialDistributionResult,
  ProviderCredentialTransferPayload,
} from "./providerCredentialDistribution.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const credential = {
  _tag: "codexChatGpt" as const,
  profile: {
    registration: { clientId: "oaiapp_test", subject: "subject-1" },
    credentials: {
      clientId: "oaiapp_test",
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
      idToken: "test-id-token",
      issuer: "https://auth.openai.com",
      expiresAt: 4_000_000_000_000,
      earliestRefreshAt: null,
      scopes: ["chatgpt.tokens.use.direct"],
      subject: "subject-1",
      email: null,
    },
  },
};

const payload: ProviderCredentialTransferPayload = {
  version: PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  sourceEnvironmentId: EnvironmentId.make("environment-source"),
  targetEnvironmentId: EnvironmentId.make("environment-target"),
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  fingerprint: "a".repeat(64),
  credential,
  dryRun: false,
};

const decodeTransferPayload = Schema.decodeUnknownExit(ProviderCredentialTransferPayload);
const encodeTransferPayload = Schema.encodeSync(ProviderCredentialTransferPayload);
const decodeDistributionResult = Schema.decodeUnknownExit(ProviderCredentialDistributionResult);

describe("provider credential distribution contracts", () => {
  it("accepts the versioned peer transfer payload, including a credential-free dry run", () => {
    const decode = decodeTransferPayload;
    expect(Exit.isSuccess(decode(payload))).toBe(true);

    const dryRunPayload: ProviderCredentialTransferPayload = {
      ...payload,
      credential: null,
      dryRun: true,
    };
    const decoded = decode(dryRunPayload);
    expect(Exit.isSuccess(decoded)).toBe(true);
    if (Exit.isSuccess(decoded)) {
      expect(decoded.value.credential).toBeNull();
    }

    const encoded = encodeTransferPayload(dryRunPayload);
    expect(encoded.credential).toBeNull();
    const roundTripped = decode(encoded);
    expect(Exit.isSuccess(roundTripped)).toBe(true);
    if (Exit.isSuccess(roundTripped)) {
      expect(roundTripped.value.credential).toBeNull();
    }
  });

  it("decodes an unknown future credential variant to an explicit unsupported marker", () => {
    const futureCredential = {
      _tag: "futureProviderCredential",
      secretMaterial: "must-not-survive-decode",
    };
    const decoded = decodeTransferPayload({ ...payload, credential: futureCredential });
    expect(Exit.isSuccess(decoded)).toBe(true);
    if (Exit.isSuccess(decoded)) {
      expect(decoded.value.credential).toEqual({
        _tag: "unsupportedCredential",
        credentialTag: "futureProviderCredential",
      });
      expect(JSON.stringify(decoded.value)).not.toContain("must-not-survive-decode");
    }
  });

  it("rejects malformed material for a credential variant this version knows", () => {
    const malformedCredential = {
      ...credential,
      profile: {
        ...credential.profile,
        credentials: { ...credential.profile.credentials, accessToken: "" },
      },
    };
    expect(
      Exit.isFailure(decodeTransferPayload({ ...payload, credential: malformedCredential })),
    ).toBe(true);
  });

  it("rejects wrong versions and malformed fingerprints", () => {
    const decode = decodeTransferPayload;
    expect(Exit.isFailure(decode({ ...payload, version: 2 }))).toBe(true);
    expect(Exit.isFailure(decode({ ...payload, fingerprint: "not-a-sha256" }))).toBe(true);
    expect(Exit.isFailure(decode({ ...payload, fingerprint: "A".repeat(64) }))).toBe(true);
  });

  it("keeps distribution results free of credential material", () => {
    const result = {
      instanceId: ProviderInstanceId.make("codex"),
      rollbackSupported: false,
      targets: [
        {
          environmentId: EnvironmentId.make("environment-target"),
          label: "Target",
          status: "imported",
          detail: null,
        },
      ],
    };
    const decoded = decodeDistributionResult(result);
    expect(Exit.isSuccess(decoded)).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("accessToken");
    expect(serialized).not.toContain("refreshToken");
    expect(serialized).not.toContain("idToken");
    expect(serialized).not.toContain("test-access-token");
  });
});
