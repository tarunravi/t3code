import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  EnvironmentId,
  PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type ProviderCredentialTransferCredential,
  type ProviderCredentialTransferPayload,
  PeerLinkError,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import type { McpClientSession } from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAuthService from "./ProviderAuthService.ts";
import * as ProviderCredentialDistribution from "./ProviderCredentialDistribution.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";

const sourceEnvironmentId = EnvironmentId.make("environment-source");
const targetEnvironmentId = EnvironmentId.make("environment-target");
const instanceId = ProviderInstanceId.make("codex");
const codexDriver = ProviderDriverKind.make("codex");
const cursorDriver = ProviderDriverKind.make("cursor");

const credential = (expiresAt = 4_000_000_000_000): ProviderCredentialTransferCredential => ({
  _tag: "codexChatGpt",
  profile: {
    registration: {
      clientId: "oaiapp_test",
      subject: "subject-1",
      email: "person@example.com",
    },
    credentials: {
      clientId: "oaiapp_test",
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
      idToken: "test-id-token",
      issuer: "https://auth.openai.com",
      expiresAt,
      earliestRefreshAt: null,
      scopes: ["chatgpt.tokens.use.direct"],
      subject: "subject-1",
      email: "person@example.com",
    },
  },
});

const caller = (
  access: "full-access" | "auto" = "full-access",
  peerLink = true,
  peerLinkEnvironmentId: EnvironmentId | undefined = sourceEnvironmentId,
): McpClientSession => ({
  sessionId: AuthSessionId.make("peer-session"),
  label: "T3 Code · Source",
  access,
  peerLink,
  ...(peerLink && peerLinkEnvironmentId !== undefined ? { peerLinkEnvironmentId } : {}),
});

const instance = (driverKind = codexDriver, transferable = true): ProviderInstance =>
  ({
    instanceId,
    driverKind,
    auth: transferable
      ? {
          exportCredentialTransfer: Effect.die("the registry controller is not called directly"),
          importCredentialTransfer: () =>
            Effect.die("the registry controller is not called directly"),
        }
      : {},
  }) as unknown as ProviderInstance;

const payload = (
  transferred: ProviderCredentialTransferCredential | null,
  overrides: Partial<ProviderCredentialTransferPayload> = {},
): ProviderCredentialTransferPayload => ({
  version: PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  sourceEnvironmentId,
  targetEnvironmentId,
  instanceId,
  driver: codexDriver,
  fingerprint:
    transferred === null
      ? ProviderCredentialDistribution.providerCredentialFingerprint(credential())
      : ProviderCredentialDistribution.providerCredentialFingerprint(transferred),
  credential: transferred,
  dryRun: transferred === null,
  ...overrides,
});

const makeTarget = (input: {
  readonly instances?: ReadonlyArray<ProviderInstance>;
  readonly exported?: ProviderCredentialTransferCredential | null;
  readonly importCredentialTransfer?: ProviderAuthService.ProviderAuthService["Service"]["importCredentialTransfer"];
}) =>
  Effect.gen(function* () {
    const imported = yield* Ref.make<ReadonlyArray<ProviderCredentialTransferCredential>>([]);
    const settingsContext = yield* Layer.build(
      ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
    );
    const settings = Context.get(settingsContext, ServerSettings.ServerSettingsService);
    const layer = ProviderCredentialDistribution.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: (id) =>
              Effect.succeed(
                (input.instances ?? [instance()]).find((candidate) => candidate.instanceId === id),
              ),
          }),
          Layer.mock(ProviderAuthService.ProviderAuthService)({
            exportCredentialTransfer: () =>
              input.exported === null || input.exported === undefined
                ? Effect.fail(
                    new ProviderSetupError({
                      instanceId,
                      operation: "export",
                      detail: "Complete this provider's sign-in before distributing it.",
                    }),
                  )
                : Effect.succeed(input.exported),
            importCredentialTransfer:
              input.importCredentialTransfer ??
              (({ credential }) =>
                Ref.update(imported, (seen) => [...seen, credential]).pipe(
                  Effect.as({
                    instanceId,
                    phase: "idle",
                    flowId: null,
                    authorizationUrl: null,
                    expiresAt: null,
                    message: null,
                  }),
                )),
          }),
          Layer.mock(PeerLinks.PeerLinks)({}),
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(targetEnvironmentId),
          }),
          Layer.succeed(ServerSettings.ServerSettingsService, settings),
          FetchHttpClient.layer,
        ),
      ),
    );
    const context = yield* Layer.build(layer);
    return {
      service: ProviderCredentialDistribution.ProviderCredentialDistribution.pipe(
        Effect.provide(Layer.succeedContext(context)),
      ),
      imported,
      settings,
    };
  });

const linkSummary = (id: string, overrides: Partial<PeerLinkSummary> = {}): PeerLinkSummary => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  urls: [`http://127.0.0.1/${id}`],
  access: "full-access",
  linkedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
  ...overrides,
});

const makeSource = (input: {
  readonly links: ReadonlyArray<PeerLinkSummary>;
  readonly resolve: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<PeerLinks.ResolvedPeerLink, PeerLinkError>;
  readonly importStatus: string;
  readonly httpStatus?: number;
  readonly redirectStatus?: 307 | 308;
  readonly errorTag?: "EnvironmentHttpForbiddenError" | "EnvironmentHttpUnauthorizedError";
  readonly networkError?: boolean;
}) => {
  const requests: Array<{
    readonly url: string;
    readonly init: RequestInit | undefined;
    readonly body: string;
  }> = [];
  const bodyText = (body: unknown) => {
    if (body === undefined || body === null) return "";
    if (typeof body === "string") return body;
    if (body instanceof Uint8Array) return new TextDecoder().decode(body);
    if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
    return String(body);
  };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init, body: bodyText(init?.body) });
    if (input.networkError === true) throw new TypeError("connection refused");
    if (input.errorTag !== undefined) {
      return new Response(
        JSON.stringify({ _tag: input.errorTag, message: "refused by the peer" }),
        {
          status: input.errorTag === "EnvironmentHttpForbiddenError" ? 403 : 401,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (input.redirectStatus !== undefined) {
      // Model what a compliant fetch would do when `follow` is wrongly left enabled.
      if (init?.redirect !== "manual") {
        return fetch("http://redirected.invalid/api/peer-link/provider-credential-import", init);
      }
      return new Response(null, {
        status: input.redirectStatus,
        headers: { location: "http://redirected.invalid/api/peer-link/provider-credential-import" },
      });
    }
    return new Response(JSON.stringify({ status: input.importStatus }), {
      status: input.httpStatus ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  const layer = ProviderCredentialDistribution.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: () => Effect.succeed(instance()),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          exportCredentialTransfer: () => Effect.succeed(credential()),
        }),
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(true),
          list: Effect.succeed(input.links),
          resolve: input.resolve,
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(sourceEnvironmentId),
        }),
        ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
        FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
      ),
    ),
  );
  const service = ProviderCredentialDistribution.ProviderCredentialDistribution.pipe(
    Effect.provide(layer),
  );
  return {
    layer,
    requests,
    get requestedUrls() {
      return requests.map((request) => request.url);
    },
    plan: service.pipe(Effect.flatMap((service) => service.plan({ instanceId }))),
    distribute: (targetEnvironmentIds: [EnvironmentId, ...EnvironmentId[]]) =>
      service.pipe(
        Effect.flatMap((service) => service.distribute({ instanceId, targetEnvironmentIds })),
      ),
  };
};

const resolvedFor = (
  link: PeerLinkSummary,
  providerCredentialImport = true,
): PeerLinks.ResolvedPeerLink => ({
  link,
  url: link.urls[0]!,
  token: "peer-token",
  capabilities: {
    repositoryIdentity: true,
    mcpModeLimitHeader: true,
    linkFence: true,
    providerCredentialImport,
  },
});

describe("ProviderCredentialDistribution source plan", () => {
  it.effect("reports per-target dry-run and link statuses", () =>
    Effect.gen(function* () {
      const eligible = linkSummary("environment-eligible");
      const unchanged = linkSummary("environment-unchanged");
      const missing = linkSummary("environment-missing");
      const mismatch = linkSummary("environment-mismatch");
      const unsupported = linkSummary("environment-unsupported");
      const lowerAccess = linkSummary("environment-lower-access", { access: "auto" });
      const expired = linkSummary("environment-expired", {
        expiresAt: DateTime.makeUnsafe(0),
        status: "expired",
      });
      const unreachable = linkSummary("environment-unreachable", { status: "unreachable" });
      const links = [
        eligible,
        unchanged,
        missing,
        mismatch,
        unsupported,
        lowerAccess,
        expired,
        unreachable,
      ];
      const source = makeSource({
        links,
        resolve: (environmentId) => {
          const link = links.find((candidate) => candidate.environmentId === environmentId);
          if (!link || link === unreachable) {
            return Effect.fail(
              new PeerLinkError({ reason: "unreachable", message: "did not answer" }),
            );
          }
          return Effect.succeed(resolvedFor(link, link !== unsupported));
        },
        importStatus: "validated",
      });
      // The HTTP stub can return only one status per service instance, so validate the common
      // eligible path here and exercise target status mapping separately below.
      const plan = yield* source.plan.pipe(Effect.provide(source.layer));
      assert.deepEqual(
        plan.targets.map((target) => target.status),
        [
          "eligible",
          "eligible",
          "eligible",
          "eligible",
          "unsupported",
          "not_full_access",
          "expired",
          "unreachable",
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("maps target dry-run statuses to explicit source plan statuses", () =>
    Effect.gen(function* () {
      const cases = [
        ["unchanged", "unchanged"],
        ["missing_instance", "missing_instance"],
        ["driver_mismatch", "driver_mismatch"],
        ["unsupported", "unsupported"],
        ["expired", "expired"],
        ["failed", "failed"],
      ] as const;
      for (const [responseStatus, expected] of cases) {
        const link = linkSummary(`environment-${responseStatus}`);
        const source = makeSource({
          links: [link],
          resolve: () => Effect.succeed(resolvedFor(link)),
          importStatus: responseStatus,
        });
        const plan = yield* source.plan.pipe(Effect.provide(source.layer));
        assert.equal(plan.targets[0]?.status, expected);
        assert.equal(source.requestedUrls.length, 1);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("reports unsupported providers before any target is contacted", () =>
    Effect.gen(function* () {
      const link = linkSummary("environment-target");
      const sourceLayer = ProviderCredentialDistribution.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              getInstance: () => Effect.succeed(instance(cursorDriver)),
            }),
            Layer.mock(ProviderAuthService.ProviderAuthService)({}),
            Layer.mock(PeerLinks.PeerLinks)({
              enabled: Effect.succeed(true),
              list: Effect.succeed([link]),
              resolve: () => Effect.succeed(resolvedFor(link)),
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(sourceEnvironmentId),
            }),
            ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
            FetchHttpClient.layer,
          ),
        ),
      );
      const service = yield* ProviderCredentialDistribution.ProviderCredentialDistribution.pipe(
        Effect.provide(sourceLayer),
      );
      const plan = yield* service.plan({ instanceId });
      assert.equal(plan.support, "unsupported");
      assert.match(plan.supportDetail ?? "", /Cursor credential distribution/);
    }).pipe(Effect.scoped),
  );
});

describe("ProviderCredentialDistribution source distribute", () => {
  const eligible = () => linkSummary("environment-eligible");
  const resolving = (link: PeerLinkSummary) => () => Effect.succeed(resolvedFor(link));

  it("fingerprints object keys in ordinal code-point order", () => {
    assert.equal(
      ProviderCredentialDistribution.providerCredentialFingerprint({
        "\uFFFF": 1,
        "\u{10000}": 2,
      } as unknown as ProviderCredentialTransferCredential),
      "5d0565db2590e7475bdf0f43c32a52eafabf71219c8a4aa8bf2099d799cefd0c",
    );
  });

  it.effect("dry-run carries no credential material", () =>
    Effect.gen(function* () {
      const link = eligible();
      const source = makeSource({
        links: [link],
        resolve: resolving(link),
        importStatus: "validated",
      });
      yield* source.plan.pipe(Effect.provide(source.layer));
      assert.equal(source.requests.length, 1);
      const body = JSON.parse(source.requests[0]!.body);
      assert.equal(body.dryRun, true);
      assert.equal(body.credential, null);
      assert.notInclude(source.requests[0]!.body, "test-access-token");
      assert.notInclude(source.requests[0]!.body, "test-refresh-token");
      assert.notInclude(source.requests[0]!.body, "test-id-token");
    }).pipe(Effect.scoped),
  );

  it.effect("real distribute carries credential material only in the peer request", () =>
    Effect.gen(function* () {
      const link = eligible();
      const source = makeSource({
        links: [link],
        resolve: resolving(link),
        importStatus: "imported",
      });
      const result = yield* source
        .distribute([link.environmentId])
        .pipe(Effect.provide(source.layer));
      assert.equal(result.targets[0]?.status, "imported");
      assert.equal(source.requests.length, 1);
      const body = JSON.parse(source.requests[0]!.body);
      assert.equal(body.dryRun, false);
      assert.equal(body.credential.profile.credentials.accessToken, "test-access-token");
      const serializedResult = JSON.stringify(result);
      assert.notInclude(serializedResult, "test-access-token");
      assert.notInclude(serializedResult, "test-refresh-token");
      assert.notInclude(serializedResult, "test-id-token");
    }).pipe(Effect.scoped),
  );

  it.effect.each([307, 308] as const)(
    "does not follow a %s redirect with credential material",
    (status) =>
      Effect.gen(function* () {
        const link = eligible();
        const source = makeSource({
          links: [link],
          resolve: resolving(link),
          importStatus: "imported",
          redirectStatus: status,
        });
        const result = yield* source
          .distribute([link.environmentId])
          .pipe(Effect.provide(source.layer));
        assert.equal(result.targets[0]?.status, "incompatible");
        assert.equal(source.requests.length, 1);
        assert.equal(source.requests[0]?.init?.redirect, "manual");
        assert.notInclude(source.requests[0]?.url ?? "", "redirected.invalid");
      }).pipe(Effect.scoped),
  );

  it.effect("distinguishes peer refusal, incompatibility, and transport unreachability", () =>
    Effect.gen(function* () {
      const link = eligible();
      const refused = makeSource({
        links: [link],
        resolve: resolving(link),
        importStatus: "imported",
        errorTag: "EnvironmentHttpForbiddenError",
      });
      const refusedResult = yield* refused
        .distribute([link.environmentId])
        .pipe(Effect.provide(refused.layer));
      assert.equal(refusedResult.targets[0]?.status, "refused");

      const malformed = makeSource({
        links: [link],
        resolve: resolving(link),
        importStatus: "not-in-the-contract",
      });
      const malformedResult = yield* malformed
        .distribute([link.environmentId])
        .pipe(Effect.provide(malformed.layer));
      assert.equal(malformedResult.targets[0]?.status, "incompatible");

      const down = makeSource({
        links: [link],
        resolve: resolving(link),
        importStatus: "imported",
        networkError: true,
      });
      const downResult = yield* down
        .distribute([link.environmentId])
        .pipe(Effect.provide(down.layer));
      assert.equal(downResult.targets[0]?.status, "unreachable");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "sends only selected linked targets once and reports unknown targets without contacting them",
    () =>
      Effect.gen(function* () {
        const link = eligible();
        const unknown = EnvironmentId.make("environment-unknown");
        const source = makeSource({
          links: [link],
          resolve: resolving(link),
          importStatus: "imported",
        });
        const result = yield* source
          .distribute([link.environmentId, unknown, link.environmentId])
          .pipe(Effect.provide(source.layer));
        assert.deepEqual(
          result.targets.map((target) => [target.environmentId, target.status]),
          [
            [link.environmentId, "imported"],
            [unknown, "unreachable"],
          ],
        );
        assert.equal(source.requests.length, 1);
      }).pipe(Effect.scoped),
  );
});

describe("ProviderCredentialDistribution target import", () => {
  it.effect("rejects a caller that is not a full-access peer link", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      const service = yield* target.service;
      for (const bad of [caller("auto"), caller("full-access", false)]) {
        const error = yield* service.import(bad, payload(credential())).pipe(Effect.flip);
        assert.equal(error._tag, "ProviderCredentialImportRefused");
      }
    }).pipe(Effect.scoped),
  );

  it.effect("validates the target instance and driver before importing", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({ instances: [] });
      const service = yield* target.service;
      assert.deepEqual(yield* service.import(caller(), payload(credential())), {
        status: "missing_instance",
      });

      const wrongDriver = yield* makeTarget({ instances: [instance(cursorDriver)] });
      const wrongDriverService = yield* wrongDriver.service;
      assert.deepEqual(yield* wrongDriverService.import(caller(), payload(credential())), {
        status: "driver_mismatch",
      });

      const unsupported = yield* makeTarget({ instances: [instance(codexDriver, false)] });
      const unsupportedService = yield* unsupported.service;
      assert.deepEqual(yield* unsupportedService.import(caller(), payload(credential())), {
        status: "unsupported",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("validates a dry run without receiving or importing the credential", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      const service = yield* target.service;
      assert.deepEqual(yield* service.import(caller(), payload(null)), { status: "validated" });
      assert.deepEqual(yield* Ref.get(target.imported), []);
      assert.deepEqual(yield* service.import(caller(), payload(credential(), { dryRun: true })), {
        status: "failed",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("reports unchanged when the target fingerprint already matches", () =>
    Effect.gen(function* () {
      const transferred = credential();
      const target = yield* makeTarget({ exported: transferred });
      const service = yield* target.service;
      assert.deepEqual(yield* service.import(caller(), payload(transferred)), {
        status: "unchanged",
      });
      assert.deepEqual(yield* Ref.get(target.imported), []);
    }).pipe(Effect.scoped),
  );

  it.effect("rejects fingerprint mismatch and expired credentials without importing", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      const service = yield* target.service;
      assert.deepEqual(
        yield* service.import(
          caller(),
          payload(credential(), {
            fingerprint: "0".repeat(64),
          }),
        ),
        { status: "fingerprint_mismatch" },
      );
      assert.deepEqual(yield* service.import(caller(), payload(credential(-1))), {
        status: "expired",
      });
      assert.deepEqual(yield* Ref.get(target.imported), []);
    }).pipe(Effect.scoped),
  );

  it.effect("rejects a payload aimed at another or the same environment", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      const service = yield* target.service;
      assert.deepEqual(
        yield* service.import(
          caller(),
          payload(credential(), { targetEnvironmentId: sourceEnvironmentId }),
        ),
        { status: "failed" },
      );
      assert.deepEqual(
        yield* service.import(
          caller("full-access", true, targetEnvironmentId),
          payload(credential(), { sourceEnvironmentId: targetEnvironmentId }),
        ),
        { status: "failed" },
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses imports while linked environments are off on the target", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      yield* target.settings.updateSettings({ linkedEnvironmentsEnabled: false });
      const service = yield* target.service;
      const error = yield* service.import(caller(), payload(credential())).pipe(Effect.flip);
      assert.equal(error._tag, "ProviderCredentialImportRefused");
      assert.deepEqual(yield* Ref.get(target.imported), []);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a source environment the authenticated link session is not bound to", () =>
    Effect.gen(function* () {
      const target = yield* makeTarget({});
      const service = yield* target.service;
      for (const bad of [caller(), caller("full-access", true, undefined)]) {
        const error = yield* service
          .import(
            bad,
            payload(credential(), { sourceEnvironmentId: EnvironmentId.make("environment-other") }),
          )
          .pipe(Effect.flip);
        assert.equal(error._tag, "ProviderCredentialImportRefused");
      }
      assert.deepEqual(yield* Ref.get(target.imported), []);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "reports an unknown future credential variant as unsupported without importing it",
    () =>
      Effect.gen(function* () {
        const target = yield* makeTarget({});
        const service = yield* target.service;
        assert.deepEqual(
          yield* service.import(
            caller(),
            payload(null, {
              dryRun: false,
              fingerprint: "a".repeat(64),
              credential: { _tag: "unsupportedCredential", credentialTag: "futureProvider" },
            }),
          ),
          { status: "unsupported" },
        );
        assert.deepEqual(yield* Ref.get(target.imported), []);
      }).pipe(Effect.scoped),
  );

  it.effect("imports valid credential material and returns only a bounded status", () =>
    Effect.gen(function* () {
      const transferred = credential();
      const target = yield* makeTarget({});
      const service = yield* target.service;
      const result = yield* service.import(caller(), payload(transferred));
      assert.deepEqual(result, { status: "imported" });
      assert.deepEqual(yield* Ref.get(target.imported), [transferred]);
      const serialized = JSON.stringify(result);
      assert.notInclude(serialized, "test-access-token");
      assert.notInclude(serialized, "test-refresh-token");
      assert.notInclude(serialized, "test-id-token");
    }).pipe(Effect.scoped),
  );
});
