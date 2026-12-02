import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  type AuthMcpClientAccess,
  EnvironmentId,
  PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  ThreadId,
  type ExecutionEnvironmentDescriptor,
  type ProviderCredentialImportResult,
  type ProviderCredentialTransferCredential,
  type ProviderCredentialTransferPayload,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { Toolkit } from "effect/ai";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderCredentialDistribution from "../provider/ProviderCredentialDistribution.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  type ServedPeer,
  servePeer,
} from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", { providerCredentialImport: true });
const instanceId = ProviderInstanceId.make("codex");
const NoTools = Toolkit.make();

const credential = (): ProviderCredentialTransferCredential => ({
  _tag: "codexChatGpt",
  profile: {
    registration: { clientId: "oaiapp_test", subject: "subject-1" },
    credentials: {
      clientId: "oaiapp_test",
      accessToken: "integration-access-token",
      refreshToken: "integration-refresh-token",
      idToken: "integration-id-token",
      issuer: "https://auth.openai.com",
      expiresAt: 4_000_000_000_000,
      earliestRefreshAt: null,
      scopes: ["chatgpt.tokens.use.direct"],
      subject: "subject-1",
      email: null,
    },
  },
});

const payload = (
  sourceEnvironmentId: EnvironmentId,
  transferred: ProviderCredentialTransferCredential | null = credential(),
): ProviderCredentialTransferPayload => ({
  version: PROVIDER_CREDENTIAL_TRANSFER_VERSION,
  sourceEnvironmentId,
  targetEnvironmentId: box.environmentId,
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  fingerprint:
    transferred === null
      ? "a".repeat(64)
      : ProviderCredentialDistribution.providerCredentialFingerprint(transferred),
  credential: transferred,
  dryRun: transferred === null,
});

const providerInstance = {
  instanceId,
  driverKind: ProviderDriverKind.make("codex"),
  auth: {
    exportCredentialTransfer: Effect.die("the registry controller is not called directly"),
    importCredentialTransfer: () => Effect.die("the registry controller is not called directly"),
  },
} as unknown as ProviderInstance;

/** The target's real distribution service and route, with only provider storage mocked. */
const serveBox = (descriptor: ExecutionEnvironmentDescriptor = box) =>
  Effect.gen(function* () {
    const imported = yield* Ref.make<ReadonlyArray<ProviderCredentialTransferCredential>>([]);
    const dryRunCredentials = yield* Ref.make<
      ReadonlyArray<ProviderCredentialTransferPayload["credential"]>
    >([]);
    const importResults = yield* Ref.make<ReadonlyArray<ProviderCredentialImportResult["status"]>>(
      [],
    );
    const realDistribution = ProviderCredentialDistribution.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            getInstance: () => Effect.succeed(providerInstance),
          }),
          Layer.mock(ProviderAuthService.ProviderAuthService)({
            exportCredentialTransfer: () =>
              Effect.fail(
                new ProviderSetupError({
                  instanceId,
                  operation: "export",
                  detail: "No existing credential in this test.",
                }),
              ),
            importCredentialTransfer: ({ credential }) =>
              Ref.update(imported, (seen) => [...seen, credential]).pipe(
                Effect.as({
                  instanceId,
                  phase: "idle",
                  flowId: null,
                  authorizationUrl: null,
                  expiresAt: null,
                  message: null,
                }),
              ),
          }),
          Layer.mock(PeerLinks.PeerLinks)({}),
          FetchHttpClient.layer,
        ),
      ),
    );
    const distribution = Layer.effect(
      ProviderCredentialDistribution.ProviderCredentialDistribution,
      Effect.gen(function* () {
        const service = yield* ProviderCredentialDistribution.ProviderCredentialDistribution;
        return {
          plan: service.plan,
          distribute: service.distribute,
          import: (caller, payload) =>
            Ref.update(dryRunCredentials, (seen) =>
              payload.dryRun ? [...seen, payload.credential] : seen,
            ).pipe(
              Effect.andThen(service.import(caller, payload)),
              Effect.tap((result) => Ref.update(importResults, (seen) => [...seen, result.status])),
            ),
        } satisfies ProviderCredentialDistribution.ProviderCredentialDistribution["Service"];
      }),
    ).pipe(Layer.provide(realDistribution));
    const peer = yield* servePeer(
      descriptor,
      McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
      Layer.empty,
      distribution,
    );
    return { ...peer, imported, dryRunCredentials, importResults };
  });

const makeLinking = Effect.map(Layer.build(layerLinkingEnvironment(laptop)), (context) =>
  Context.get(context, PeerLinks.PeerLinks),
);

const askBox = (
  b: ServedPeer,
  bearer: string | undefined,
  body: ProviderCredentialTransferPayload,
  headers: Record<string, string> = {},
) =>
  HttpClient.execute(
    HttpClientRequest.post(`${b.url}/api/peer-link/provider-credential-import`).pipe(
      HttpClientRequest.setHeaders({
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...headers,
      }),
      HttpClientRequest.setBody(HttpBody.text(JSON.stringify(body), "application/json")),
    ),
  ).pipe(
    Effect.map((response) => response.status),
    Effect.provide(FetchHttpClient.layer),
  );

const linkTokenOf = (links: PeerLinks.PeerLinks["Service"]) =>
  links.resolve(box.environmentId).pipe(Effect.map((resolved) => resolved.token));

it.effect("a full-access linked environment imports a credential through the peer route", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const links = yield* makeLinking;
      yield* linkTo(links, b, "full-access");
      const token = yield* linkTokenOf(links);
      // The registration-bound source identity is what lets this exact payload authenticate.
      assert.equal(yield* askBox(b, token, payload(laptop.environmentId)), 200);
      assert.equal((yield* Ref.get(b.imported)).length, 1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("validates a source dry run through the peer route with a null credential", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const links = yield* makeLinking;
      yield* linkTo(links, b, "full-access");
      const sourceDistribution = ProviderCredentialDistribution.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              getInstance: () => Effect.succeed(providerInstance),
            }),
            Layer.mock(ProviderAuthService.ProviderAuthService)({
              exportCredentialTransfer: () => Effect.succeed(credential()),
              importCredentialTransfer: () =>
                Effect.die("a source dry run does not import credential material"),
            }),
            Layer.succeed(PeerLinks.PeerLinks, links),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(laptop.environmentId),
              getDescriptor: Effect.succeed(laptop),
            }),
            ServerSettings.layerTest({ linkedEnvironmentsEnabled: true }),
            FetchHttpClient.layer,
          ),
        ),
      );
      const source = yield* ProviderCredentialDistribution.ProviderCredentialDistribution.pipe(
        Effect.provide(sourceDistribution),
      );
      const plan = yield* source.plan({ instanceId });
      assert.deepEqual(
        plan.targets.map((target) => target.status),
        ["eligible"],
      );
      assert.deepEqual(yield* Ref.get(b.dryRunCredentials), [null]);
      assert.deepEqual(yield* Ref.get(b.importResults), ["validated"]);
      assert.deepEqual(yield* Ref.get(b.imported), []);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses browser, thread, non-peer, and lower-access callers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const links = yield* makeLinking;
      yield* linkTo(links, b, "full-access");
      const fullAccessToken = yield* linkTokenOf(links);
      const body = payload(laptop.environmentId);

      assert.equal(
        yield* askBox(b, fullAccessToken, body, { origin: "https://app.t3.codes" }),
        403,
      );

      const agent = yield* b.auth.issueMcpClientSession({
        label: "Outside agent",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      assert.equal(yield* askBox(b, agent.token, body), 403);

      const registry = yield* McpSessionRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(box.environmentId),
            getDescriptor: Effect.succeed(box),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.build,
      );
      const thread = yield* Context.get(registry, McpSessionRegistry.McpSessionRegistry).issue({
        threadId: ThreadId.make("thread:credential-import"),
        providerInstanceId: instanceId,
      });
      assert.equal(
        yield* askBox(b, thread.config.authorizationHeader.slice("Bearer ".length), body),
        401,
      );

      for (const access of ["read-only", "approval-required", "auto"] as const) {
        const otherLinks = yield* makeLinking;
        yield* linkTo(otherLinks, b, access as AuthMcpClientAccess);
        assert.equal(yield* askBox(b, yield* linkTokenOf(otherLinks), body), 403);
      }
      assert.deepEqual(yield* Ref.get(b.imported), []);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses imports while linked environments are off on the target", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const links = yield* makeLinking;
      yield* linkTo(links, b, "full-access");
      const token = yield* linkTokenOf(links);
      yield* b.settings.updateSettings({ linkedEnvironmentsEnabled: false });
      assert.equal(yield* askBox(b, token, payload(laptop.environmentId)), 403);
      assert.deepEqual(yield* Ref.get(b.imported), []);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
