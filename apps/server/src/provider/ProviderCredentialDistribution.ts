// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside pure credential fingerprinting.
import * as NodeCrypto from "node:crypto";

import {
  PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  ProviderCredentialDistributionError,
  type EnvironmentId,
  type ProviderCredentialDistributionPlan,
  type ProviderCredentialDistributionPlanInput,
  type ProviderCredentialDistributionPlanTarget,
  type ProviderCredentialDistributionResult,
  type ProviderCredentialDistributionTargetResult,
  type ProviderCredentialImportResult,
  type ProviderCredentialTransferCredential,
  type ProviderCredentialTransferPayload,
  type ProviderCredentialDistributeInput,
  ProviderDriverKind,
  TrimmedNonEmptyString,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProviderAuthService from "./ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

const PeerCredentialApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

const CODEX_DRIVER = ProviderDriverKind.make("codex");

/** Stable JSON so the same decoded credential fingerprints identically on both hosts. */
const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
  return `{${entries.join(",")}}`;
};

export const providerCredentialFingerprint = (credential: ProviderCredentialTransferCredential) =>
  NodeCrypto.createHash("sha256").update(canonicalJson(credential), "utf8").digest("hex");

const labelOf = (label: string) => {
  const trimmed = label.trim();
  return TrimmedNonEmptyString.make(trimmed.length === 0 ? "Linked environment" : trimmed);
};

const credentialExpiresAt = (credential: ProviderCredentialTransferCredential) => {
  switch (credential._tag) {
    case "codexChatGpt":
      return credential.profile.credentials.expiresAt;
  }
};

const credentialMatchesDriver = (
  credential: ProviderCredentialTransferCredential,
  driver: ProviderDriverKind,
) => credential._tag === "codexChatGpt" && driver === CODEX_DRIVER;

const failure = (operation: string, detail: string) =>
  new ProviderCredentialDistributionError({ operation, detail });

export class ProviderCredentialImportRefused extends Schema.TaggedError<ProviderCredentialImportRefused>()(
  "ProviderCredentialImportRefused",
  {
    message: Schema.String,
  },
) {}

export class ProviderCredentialDistribution extends Context.Service<
  ProviderCredentialDistribution,
  {
    readonly plan: (
      input: ProviderCredentialDistributionPlanInput,
    ) => Effect.Effect<ProviderCredentialDistributionPlan, ProviderCredentialDistributionError>;
    readonly distribute: (
      input: ProviderCredentialDistributeInput,
    ) => Effect.Effect<ProviderCredentialDistributionResult, ProviderCredentialDistributionError>;
    /** Target-side import. `payload` carries a secret only when `dryRun` is false. */
    readonly import: (
      caller: EnvironmentAuth.McpClientSession,
      payload: ProviderCredentialTransferPayload,
    ) => Effect.Effect<
      ProviderCredentialImportResult,
      ProviderCredentialImportRefused | ProviderCredentialDistributionError
    >;
  }
>()("t3/provider/ProviderCredentialDistribution") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providerAuth = yield* ProviderAuthService.ProviderAuthService;
  const links = yield* PeerLinks.PeerLinks;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;

  const instanceSupport = Effect.fnUntraced(function* (
    instanceId: ProviderCredentialDistributionPlanInput["instanceId"],
  ) {
    const instance = yield* registry.getInstance(instanceId);
    if (!instance) {
      return {
        instance,
        driver: null,
        support: "missing_instance" as const,
        detail: "This provider instance is no longer available.",
        credential: null,
      };
    }
    const transferable =
      instance.driverKind === CODEX_DRIVER &&
      instance.auth?.exportCredentialTransfer !== undefined &&
      instance.auth.importCredentialTransfer !== undefined;
    if (!transferable) {
      return {
        instance,
        driver: instance.driverKind,
        support: "unsupported" as const,
        detail:
          instance.driverKind === ProviderDriverKind.make("cursor")
            ? "Cursor credential distribution is not available in this MVP."
            : "This provider does not support credential distribution.",
        credential: null,
      };
    }
    const exported = yield* providerAuth
      .exportCredentialTransfer({ instanceId })
      .pipe(Effect.option);
    if (Option.isNone(exported)) {
      return {
        instance,
        driver: instance.driverKind,
        support: "not_authenticated" as const,
        detail: "Complete this provider's sign-in before distributing it.",
        credential: null,
      };
    }
    const expiresAt = credentialExpiresAt(exported.value);
    if (expiresAt <= (yield* Clock.currentTimeMillis)) {
      return {
        instance,
        driver: instance.driverKind,
        support: "expired" as const,
        detail: "This provider sign-in has expired. Sign in again before distributing it.",
        credential: null,
      };
    }
    return {
      instance,
      driver: instance.driverKind,
      support: "ready" as const,
      detail: null,
      credential: exported.value,
    };
  });

  const postImport = Effect.fnUntraced(function* (
    peer: PeerLinks.ResolvedPeerLink,
    payload: ProviderCredentialTransferPayload,
  ) {
    const api = yield* HttpApiClient.make(PeerCredentialApi, { baseUrl: peer.url }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    return yield* api.peerLink
      .providerCredentialImport({
        headers: { authorization: `Bearer ${peer.token}` },
        payload,
      })
      .pipe(Effect.timeout(PeerLinks.probeTimeout(peer.url)));
  });

  const targetBase = (
    environmentId: EnvironmentId,
    label: string,
    status: ProviderCredentialDistributionPlanTarget["status"],
    detail: string | null,
  ): ProviderCredentialDistributionPlanTarget => ({
    environmentId,
    label: labelOf(label),
    status,
    detail,
  });

  const evaluateTarget = Effect.fnUntraced(function* (
    link: {
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly access: string;
      readonly expiresAt: DateTime.Utc;
    },
    dryRunPayload: (fingerprint: string) => ProviderCredentialTransferPayload,
    fingerprint: string | null,
    sourceReady: boolean,
  ): Effect.fn.Return<ProviderCredentialDistributionPlanTarget> {
    if (DateTime.isLessThanOrEqualTo(link.expiresAt, yield* DateTime.now)) {
      return targetBase(link.environmentId, link.label, "expired", "The link has expired.");
    }
    if (link.access !== "full-access") {
      return targetBase(
        link.environmentId,
        link.label,
        "not_full_access",
        "Credential distribution requires a full-access link.",
      );
    }
    if (!sourceReady || fingerprint === null) {
      return targetBase(
        link.environmentId,
        link.label,
        "failed",
        "The source sign-in is not ready.",
      );
    }
    const resolved = yield* links.resolve(link.environmentId).pipe(Effect.option);
    if (Option.isNone(resolved)) {
      return targetBase(
        link.environmentId,
        link.label,
        "unreachable",
        "The linked environment is unreachable or no longer answers as itself.",
      );
    }
    const peer = resolved.value;
    if (peer.capabilities.providerCredentialImport !== true) {
      return targetBase(
        link.environmentId,
        link.label,
        "unsupported",
        "Update the linked environment to a version that supports credential distribution.",
      );
    }
    const result = yield* postImport(peer, dryRunPayload(fingerprint)).pipe(
      Effect.map((response) => ({ type: "response" as const, response })),
      // Never retain or log the cause here: a peer/http decoding failure can carry response text.
      Effect.orElseSucceed(() => ({ type: "unreachable" as const })),
    );
    if (result.type === "unreachable") {
      return targetBase(
        link.environmentId,
        peer.link.label,
        "unreachable",
        "The linked environment did not accept the credential-distribution check.",
      );
    }
    switch (result.response.status) {
      case "validated":
        return targetBase(link.environmentId, peer.link.label, "eligible", null);
      case "unchanged":
        return targetBase(
          link.environmentId,
          peer.link.label,
          "unchanged",
          "The same sign-in is already present there.",
        );
      case "missing_instance":
        return targetBase(
          link.environmentId,
          peer.link.label,
          "missing_instance",
          "The same provider instance ID does not exist there.",
        );
      case "driver_mismatch":
        return targetBase(
          link.environmentId,
          peer.link.label,
          "driver_mismatch",
          "That instance ID belongs to a different provider there.",
        );
      case "unsupported":
        return targetBase(
          link.environmentId,
          peer.link.label,
          "unsupported",
          "The linked environment does not support this provider credential.",
        );
      case "expired":
        return targetBase(
          link.environmentId,
          peer.link.label,
          "expired",
          "The credential is expired.",
        );
      default:
        return targetBase(
          link.environmentId,
          peer.link.label,
          "failed",
          "The linked environment rejected the credential-distribution check.",
        );
    }
  });

  const sourcePlan = Effect.fn("ProviderCredentialDistribution.plan")(function* (
    input: ProviderCredentialDistributionPlanInput,
  ) {
    if (!(yield* links.enabled)) {
      return yield* failure("plan", PeerLinks.LINKED_ENVIRONMENTS_OFF);
    }
    const sourceEnvironmentId = yield* environment.getEnvironmentId;
    const support = yield* instanceSupport(input.instanceId);
    const linked = yield* links.list.pipe(
      Effect.mapError(() =>
        failure("plan", "Linked environments could not be read. The server log has details."),
      ),
    );
    const fingerprint =
      support.credential === null ? null : providerCredentialFingerprint(support.credential);
    const dryRunPayload = (fingerprintValue: string): ProviderCredentialTransferPayload => ({
      version: PROVIDER_CREDENTIAL_TRANSFER_VERSION,
      sourceEnvironmentId,
      targetEnvironmentId: "environment-target-placeholder" as EnvironmentId,
      instanceId: input.instanceId,
      driver: support.driver ?? CODEX_DRIVER,
      fingerprint: fingerprintValue,
      credential: null,
      dryRun: true,
    });
    const targets = yield* Effect.forEach(
      linked,
      (link) =>
        evaluateTarget(
          link,
          (fingerprintValue) => ({
            ...dryRunPayload(fingerprintValue),
            targetEnvironmentId: link.environmentId,
          }),
          fingerprint,
          support.support === "ready",
        ),
      { concurrency: 4 },
    );
    return {
      instanceId: input.instanceId,
      driver: support.driver,
      support: support.support,
      supportDetail: support.detail,
      rollbackSupported: false,
      targets,
    } satisfies ProviderCredentialDistributionPlan;
  });

  const distribute = Effect.fn("ProviderCredentialDistribution.distribute")(function* (
    input: ProviderCredentialDistributeInput,
  ) {
    if (!(yield* links.enabled)) {
      return yield* failure("distribute", PeerLinks.LINKED_ENVIRONMENTS_OFF);
    }
    const sourceEnvironmentId = yield* environment.getEnvironmentId;
    const support = yield* instanceSupport(input.instanceId);
    if (support.support !== "ready" || support.credential === null || support.driver === null) {
      return yield* failure(
        "distribute",
        support.detail ?? "This provider sign-in cannot be distributed.",
      );
    }
    const fingerprint = providerCredentialFingerprint(support.credential);
    const requested = new Set<EnvironmentId>(input.targetEnvironmentIds);
    const linked = yield* links.list.pipe(
      Effect.mapError(() =>
        failure("distribute", "Linked environments could not be read. The server log has details."),
      ),
    );
    const byId = new Map(linked.map((link) => [link.environmentId, link]));
    const targets = yield* Effect.forEach(
      [...requested],
      (environmentId) =>
        Effect.gen(function* () {
          const finish = (
            label: string,
            status: ProviderCredentialDistributionTargetResult["status"],
            detail: string | null,
          ): ProviderCredentialDistributionTargetResult => ({
            environmentId,
            label: labelOf(label),
            status,
            detail,
          });
          const link = byId.get(environmentId);
          if (!link)
            return finish(
              "Linked environment",
              "unreachable",
              "That environment is not linked here.",
            );
          if (DateTime.isLessThanOrEqualTo(link.expiresAt, yield* DateTime.now)) {
            return finish(link.label, "expired", "The link has expired.");
          }
          if (link.access !== "full-access") {
            return finish(
              link.label,
              "not_full_access",
              "Credential distribution requires a full-access link.",
            );
          }
          const resolved = yield* links.resolve(environmentId).pipe(Effect.option);
          if (Option.isNone(resolved)) {
            return finish(
              link.label,
              "unreachable",
              "The linked environment is unreachable or no longer answers as itself.",
            );
          }
          const peer = resolved.value;
          if (peer.capabilities.providerCredentialImport !== true) {
            return finish(
              peer.link.label,
              "unsupported",
              "Update the linked environment to a version that supports credential distribution.",
            );
          }
          const payload: ProviderCredentialTransferPayload = {
            version: PROVIDER_CREDENTIAL_TRANSFER_VERSION,
            sourceEnvironmentId,
            targetEnvironmentId: environmentId,
            instanceId: input.instanceId,
            driver: support.driver,
            fingerprint,
            credential: support.credential,
            dryRun: false,
          };
          const result = yield* postImport(peer, payload).pipe(
            Effect.map((response) => ({ type: "response" as const, response })),
            // Never retain or log the cause here: a peer/http decoding failure can carry response text.
            Effect.orElseSucceed(() => ({ type: "unreachable" as const })),
          );
          if (result.type === "unreachable") {
            return finish(
              peer.link.label,
              "unreachable",
              "The linked environment did not accept the credential import.",
            );
          }
          switch (result.response.status) {
            case "imported":
              return finish(peer.link.label, "imported", null);
            case "unchanged":
              return finish(
                peer.link.label,
                "unchanged",
                "The same sign-in is already present there.",
              );
            case "missing_instance":
              return finish(
                peer.link.label,
                "missing_instance",
                "The same provider instance ID does not exist there.",
              );
            case "driver_mismatch":
              return finish(
                peer.link.label,
                "driver_mismatch",
                "That instance ID belongs to a different provider there.",
              );
            case "unsupported":
              return finish(
                peer.link.label,
                "unsupported",
                "The linked environment does not support this provider credential.",
              );
            case "expired":
              return finish(peer.link.label, "expired", "The credential is expired.");
            default:
              return finish(
                peer.link.label,
                "failed",
                "The linked environment rejected the credential import.",
              );
          }
        }),
      { concurrency: 4 },
    );
    return {
      instanceId: input.instanceId,
      rollbackSupported: false,
      targets,
    } satisfies ProviderCredentialDistributionResult;
  });

  const importCredential = Effect.fn("ProviderCredentialDistribution.import")(function* (
    caller: EnvironmentAuth.McpClientSession,
    payload: ProviderCredentialTransferPayload,
  ) {
    const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
    if (
      !caller.peerLink ||
      caller.access !== "full-access" ||
      (maxRuntimeMode !== undefined && maxRuntimeMode !== "full-access")
    ) {
      return yield* new ProviderCredentialImportRefused({
        message: "Only a full-access linked environment may import a provider credential.",
      });
    }
    const targetEnvironmentId = yield* environment.getEnvironmentId;
    if (
      payload.targetEnvironmentId !== targetEnvironmentId ||
      payload.sourceEnvironmentId === targetEnvironmentId
    ) {
      return { status: "failed" } satisfies ProviderCredentialImportResult;
    }
    const instance = yield* registry.getInstance(payload.instanceId);
    if (!instance) return { status: "missing_instance" } satisfies ProviderCredentialImportResult;
    if (instance.driverKind !== payload.driver) {
      return { status: "driver_mismatch" } satisfies ProviderCredentialImportResult;
    }
    if (
      instance.auth?.exportCredentialTransfer === undefined ||
      instance.auth.importCredentialTransfer === undefined
    ) {
      return { status: "unsupported" } satisfies ProviderCredentialImportResult;
    }
    const existing = yield* providerAuth
      .exportCredentialTransfer({ instanceId: payload.instanceId })
      .pipe(Effect.option);
    if (
      Option.isSome(existing) &&
      providerCredentialFingerprint(existing.value) === payload.fingerprint
    ) {
      return { status: "unchanged" } satisfies ProviderCredentialImportResult;
    }
    if (payload.dryRun) {
      return payload.credential === null
        ? ({ status: "validated" } satisfies ProviderCredentialImportResult)
        : ({ status: "failed" } satisfies ProviderCredentialImportResult);
    }
    const credential = payload.credential;
    if (
      credential === null ||
      !credentialMatchesDriver(credential, payload.driver) ||
      providerCredentialFingerprint(credential) !== payload.fingerprint
    ) {
      return { status: "fingerprint_mismatch" } satisfies ProviderCredentialImportResult;
    }
    if (credentialExpiresAt(credential) <= (yield* Clock.currentTimeMillis)) {
      return { status: "expired" } satisfies ProviderCredentialImportResult;
    }
    return yield* providerAuth
      .importCredentialTransfer({ instanceId: payload.instanceId, credential })
      .pipe(
        Effect.as({ status: "imported" } satisfies ProviderCredentialImportResult),
        // Provider errors contain only fixed operator-facing text, but this route deliberately
        // reduces them further so a future provider cannot leak credential material downstream.
        Effect.orElseSucceed(() => ({ status: "failed" as const })),
      );
  });

  return ProviderCredentialDistribution.of({
    plan: sourcePlan,
    distribute,
    import: importCredential,
  });
});

export const layer = Layer.effect(ProviderCredentialDistribution, make);
