import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ChatGptTransferredProfile } from "./providerSetup.ts";

export const PROVIDER_CREDENTIAL_TRANSFER_VERSION = 1;

export const ProviderCredentialFingerprint = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);
export type ProviderCredentialFingerprint = typeof ProviderCredentialFingerprint.Type;

export const ProviderCredentialTransferCredential = Schema.TaggedStruct("codexChatGpt", {
  profile: ChatGptTransferredProfile,
});
export type ProviderCredentialTransferCredential = typeof ProviderCredentialTransferCredential.Type;

/**
 * Versioned server-to-server credential material. This schema is for the peer-link
 * import endpoint only: it must never appear in a client RPC result, projection,
 * event, analytics payload, or log annotation.
 */
export const ProviderCredentialTransferPayload = Schema.Struct({
  version: Schema.Literal(PROVIDER_CREDENTIAL_TRANSFER_VERSION),
  sourceEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  fingerprint: ProviderCredentialFingerprint,
  /** Null only for a dry run: target topology can be validated without transmitting the secret. */
  credential: Schema.NullOr(ProviderCredentialTransferCredential),
  dryRun: Schema.Boolean,
});
export type ProviderCredentialTransferPayload = typeof ProviderCredentialTransferPayload.Type;

export const ProviderCredentialImportResult = Schema.Struct({
  status: Schema.Literals([
    "imported",
    "unchanged",
    "validated",
    "unsupported",
    "missing_instance",
    "driver_mismatch",
    "expired",
    "fingerprint_mismatch",
    "failed",
  ]),
});
export type ProviderCredentialImportResult = typeof ProviderCredentialImportResult.Type;

export const ProviderCredentialDistributionSupport = Schema.Literals([
  "ready",
  "unsupported",
  "missing_instance",
  "not_authenticated",
  "expired",
]);
export type ProviderCredentialDistributionSupport =
  typeof ProviderCredentialDistributionSupport.Type;

export const ProviderCredentialPlanTargetStatus = Schema.Literals([
  "eligible",
  "unchanged",
  "unsupported",
  "unreachable",
  "missing_instance",
  "driver_mismatch",
  "expired",
  "not_full_access",
  "failed",
]);
export type ProviderCredentialPlanTargetStatus = typeof ProviderCredentialPlanTargetStatus.Type;

export const ProviderCredentialDistributionTargetStatus = Schema.Literals([
  "imported",
  "unchanged",
  "unsupported",
  "unreachable",
  "missing_instance",
  "driver_mismatch",
  "not_full_access",
  "expired",
  "failed",
]);
export type ProviderCredentialDistributionTargetStatus =
  typeof ProviderCredentialDistributionTargetStatus.Type;

export const ProviderCredentialDistributionPlanInput = Schema.Struct({
  instanceId: ProviderInstanceId,
});
export type ProviderCredentialDistributionPlanInput =
  typeof ProviderCredentialDistributionPlanInput.Type;

export const ProviderCredentialDistributionPlanTarget = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  status: ProviderCredentialPlanTargetStatus,
  detail: Schema.NullOr(Schema.String),
});
export type ProviderCredentialDistributionPlanTarget =
  typeof ProviderCredentialDistributionPlanTarget.Type;

export const ProviderCredentialDistributionPlan = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: Schema.NullOr(ProviderDriverKind),
  support: ProviderCredentialDistributionSupport,
  supportDetail: Schema.NullOr(Schema.String),
  rollbackSupported: Schema.Literal(false),
  targets: Schema.Array(ProviderCredentialDistributionPlanTarget),
});
export type ProviderCredentialDistributionPlan = typeof ProviderCredentialDistributionPlan.Type;

export const ProviderCredentialDistributeInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  targetEnvironmentIds: Schema.NonEmptyArray(EnvironmentId).check(Schema.isMaxLength(32)),
});
export type ProviderCredentialDistributeInput = typeof ProviderCredentialDistributeInput.Type;

export const ProviderCredentialDistributionTargetResult = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  status: ProviderCredentialDistributionTargetStatus,
  detail: Schema.NullOr(Schema.String),
});
export type ProviderCredentialDistributionTargetResult =
  typeof ProviderCredentialDistributionTargetResult.Type;

export const ProviderCredentialDistributionResult = Schema.Struct({
  instanceId: ProviderInstanceId,
  rollbackSupported: Schema.Literal(false),
  targets: Schema.Array(ProviderCredentialDistributionTargetResult),
});
export type ProviderCredentialDistributionResult = typeof ProviderCredentialDistributionResult.Type;

export class ProviderCredentialDistributionError extends Schema.TaggedError<ProviderCredentialDistributionError>()(
  "ProviderCredentialDistributionError",
  {
    operation: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
