// @effect-diagnostics globalFetch:off globalFetchInEffect:off - drives the real HTTP routes.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { normalizeColor, normalizeShape } from "@t3tools/bots/look";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type AuthEnvironmentScope,
  type BotId,
  type OrchestrationV2AppThread,
  type Project,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";
import * as BotComputerService from "./computer/BotComputerService.ts";
import * as BotComputerViewerProxy from "./computer/BotComputerViewerProxy.ts";
import * as CuaSpaceAdapter from "./computer/CuaSpaceAdapter.ts";
import * as FakeCuaSpaceAdapter from "./computer/FakeCuaSpaceAdapter.ts";
import * as BotHttp from "./http.ts";
import { FetchHttpClient } from "effect/http";

interface PresentedBot {
  readonly handle: string;
  readonly name: string;
  readonly main: boolean;
  readonly character: string;
  readonly threadId: string | null;
  readonly projectId?: string | null;
  readonly shape: string;
  readonly color: string;
  readonly characterMode: boolean;
  readonly pet: boolean;
  readonly configuredPet: boolean | null;
}

const orchestrator = Effect.gen(function* () {
  const threads = yield* Ref.make<ReadonlyArray<{ id: ThreadId; botId: BotId }>>([]);
  return Layer.mock(Orchestrator.OrchestratorV2)({
    dispatch: (command) =>
      Effect.gen(function* () {
        if (command.type !== "thread.create" || command.managedByBotId === undefined) {
          return yield* Effect.die(`unexpected ${command.type}`);
        }
        const row = { id: command.threadId, botId: command.managedByBotId };
        yield* Ref.update(threads, (rows) => [...rows, row]);
        return { sequence: 1, storedEvents: [] };
      }),
    findManagedBotThreadId: (botId) =>
      Ref.get(threads).pipe(
        Effect.map((rows) => rows.find((row) => row.botId === botId)?.id ?? null),
      ),
    findThread: (id) =>
      Ref.get(threads).pipe(
        Effect.map((rows) => {
          const row = rows.find((entry) => entry.id === id);
          return row === undefined
            ? null
            : ({ id, managedByBotId: row.botId, deletedAt: null } as OrchestrationV2AppThread);
        }),
      ),
  });
});

// A store whose handle check always misses, as when another request inserts the handle between
// the check and the insert.
const racingStore = Layer.effect(
  BotStore.BotStore,
  Effect.gen(function* () {
    const store = yield* BotStore.BotStore;
    return { ...store, handleTaken: () => Effect.succeed(false) };
  }),
).pipe(Layer.provide(BotStore.layer));

const serveBots = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  store: Layer.Layer<BotStore.BotStore, never, BotDatabase.BotDatabase> = BotStore.layer,
) =>
  Effect.gen(function* () {
    const cua = yield* FakeCuaSpaceAdapter.make;
    const deps = Layer.mergeAll(
      store.pipe(Layer.provide(BotDatabase.layerAt(":memory:"))),
      BotMemory.layer,
      ServerConfig.layerTest("/tmp", { prefix: "t3-bot-http-" }),
      yield* orchestrator,
      Layer.mock(ProjectService.ProjectService)({
        bootstrap: () =>
          Effect.succeed({ created: true, project: { id: ProjectId.make("proj-bot") } as Project }),
      }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        authenticateHttpRequest: () =>
          Effect.succeed({ scopes } as unknown as EnvironmentAuth.AuthenticatedSession),
      }),
      // The bot-computer control plane shares one service + proxy instance.
      BotComputerViewerProxy.layer.pipe(
        Layer.provideMerge(BotComputerService.layer),
        Layer.provide(
          Layer.mergeAll(
            store.pipe(Layer.provide(BotDatabase.layerAt(":memory:"))),
            Layer.succeed(CuaSpaceAdapter.CuaSpaceAdapter, cua.service),
            Layer.mock(SessionStore.SessionStore)({
              cookieName: "t3_session",
              legacyCookieName: undefined,
              awaitInvalidation: () => Effect.never,
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            FetchHttpClient.layer,
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(NodeServices.layer));
    yield* Layer.build(
      HttpRouter.serve(BotHttp.layer, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provide(deps),
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    return (path: string, init?: RequestInit) =>
      Effect.promise(async () => {
        const response = await fetch(`http://${host}:${address.port}${path}`, {
          ...init,
          headers: { "content-type": "application/json" },
        });
        const body = (await response.json().catch(() => null)) as {
          readonly bot?: PresentedBot;
          readonly bots?: ReadonlyArray<PresentedBot>;
          readonly error?: string;
        } | null;
        return { status: response.status, body };
      });
  });

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
const remove: RequestInit = { method: "DELETE" };

it.live("creates a bot with a normalised look, its own handle and its thread", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
    const created = yield* request(
      "/api/bots",
      post({ name: " Nova ", shape: "hexagon", color: "#2b90f0" }),
    );
    assert.strictEqual(created.status, 201);
    assert.deepInclude(created.body?.bot, {
      handle: "nova",
      name: "Nova",
      main: false,
      character: "custom",
      shape: "hex",
      color: "blue",
    });
    assert.isString(created.body?.bot?.threadId);
    assert.strictEqual(created.body?.bot?.projectId, "proj-bot");

    const again = yield* request("/api/bots", post({ name: "Nova" }));
    assert.strictEqual(again.status, 201);
    assert.strictEqual(again.body?.bot?.handle, "nova-2");
    assert.strictEqual(again.body?.bot?.shape, normalizeShape(undefined, "nova-2"));
    assert.strictEqual(again.body?.bot?.color, normalizeColor(undefined, "nova-2").id);

    const read = yield* request("/api/bots/nova");
    assert.strictEqual(read.body?.bot?.color, "blue");

    assert.strictEqual((yield* request("/api/bots", post({ name: "" }))).status, 400);
    assert.strictEqual((yield* request("/api/bots", post({ name: "X", main: true }))).status, 400);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("takes the next handle when another request claims it first", () =>
  Effect.gen(function* () {
    const request = yield* serveBots(
      [AuthOrchestrationReadScope, AuthSettingsWriteScope],
      racingStore,
    );
    const first = yield* request("/api/bots", post({ name: "Nova" }));
    const second = yield* request("/api/bots", post({ name: "Nova" }));
    assert.deepStrictEqual(
      [first.status, first.body?.bot?.handle, second.status, second.body?.bot?.handle],
      [201, "nova", 201, "nova-2"],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses to create a bot without the settings write scope", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope]);
    assert.strictEqual((yield* request("/api/bots", post({ name: "Nova" }))).status, 401);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("archives a bot and promotes the next active bot by handle", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
    for (const name of ["Nova", "Lumi", "Kai", "Zed"]) {
      assert.strictEqual((yield* request("/api/bots", post({ name }))).status, 201);
    }
    assert.strictEqual((yield* request("/api/bots/lumi", patch({ main: true }))).status, 200);
    assert.strictEqual((yield* request("/api/bots/zed", remove)).status, 204);
    assert.strictEqual((yield* request("/api/bots/lumi")).body?.bot?.main, true);
    assert.strictEqual((yield* request("/api/bots/lumi/threads", remove)).status, 404);
    assert.strictEqual((yield* request("/api/bots/lumi", remove)).status, 204);
    assert.strictEqual((yield* request("/api/bots/lumi")).status, 404);
    assert.strictEqual((yield* request("/api/bots/lumi", remove)).status, 404);
    assert.strictEqual((yield* request("/api/bots/kai")).body?.bot?.main, true);
    assert.strictEqual((yield* request("/api/bots/nova")).body?.bot?.main, false);
    assert.strictEqual((yield* request("/api/bots/kai", remove)).status, 204);
    assert.strictEqual((yield* request("/api/bots/nova")).body?.bot?.main, true);
    assert.strictEqual((yield* request("/api/bots/nova", remove)).status, 204);
    assert.deepStrictEqual((yield* request("/api/bots")).body?.bots, []);
    assert.strictEqual(
      (yield* request("/api/bots", post({ name: "Lumi" }))).body?.bot?.handle,
      "lumi-2",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("refuses to archive a bot without the settings write scope", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope]);
    assert.strictEqual((yield* request("/api/bots/lumi", remove)).status, 401);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("patches a preset bot's shape and colour, and null goes back to its own look", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
    yield* request("/api/bots", post({ name: "Kai", characterMode: true, character: "kai" }));
    const seeded = yield* request("/api/bots/kai");
    assert.strictEqual(seeded.body?.bot?.shape, normalizeShape(undefined, "kai"));
    assert.strictEqual(seeded.body?.bot?.color, normalizeColor(undefined, "kai").id);

    const changed = yield* request("/api/bots/kai", patch({ shape: "Star", color: "#ff3e50" }));
    assert.strictEqual(changed.status, 200);
    assert.strictEqual(changed.body?.bot?.shape, "star");
    assert.strictEqual(changed.body?.bot?.color, "red");
    assert.strictEqual((yield* request("/api/bots/kai")).body?.bot?.shape, "star");

    const cleared = yield* request("/api/bots/kai", patch({ shape: null, color: null }));
    assert.strictEqual(cleared.body?.bot?.shape, seeded.body?.bot?.shape);
    assert.strictEqual(cleared.body?.bot?.color, seeded.body?.bot?.color);

    assert.strictEqual((yield* request("/api/bots/kai", patch({ shape: 3 }))).status, 400);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("patches Character Mode and the pet, and the pet follows Character Mode", () =>
  Effect.gen(function* () {
    const request = yield* serveBots([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
    yield* request("/api/bots", post({ name: "Lumi" }));
    const seeded = yield* request("/api/bots/lumi");
    assert.deepInclude(seeded.body?.bot, { characterMode: false, pet: false, configuredPet: null });

    const on = yield* request("/api/bots/lumi", patch({ characterMode: true }));
    assert.deepInclude(on.body?.bot, { characterMode: true, pet: true, configuredPet: null });

    const optedOut = yield* request("/api/bots/lumi", patch({ pet: false }));
    assert.deepInclude(optedOut.body?.bot, {
      characterMode: true,
      pet: false,
      configuredPet: false,
    });

    const cleared = yield* request("/api/bots/lumi", patch({ characterMode: null, pet: null }));
    assert.deepInclude(cleared.body?.bot, { characterMode: false, pet: false });

    assert.strictEqual((yield* request("/api/bots/lumi", patch({ pet: "yes" }))).status, 400);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "serves a preset bot's bundled model and takes its avatar failure report with read scope",
  () =>
    Effect.gen(function* () {
      const request = yield* serveBots([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
      yield* request("/api/bots", post({ name: "Lumi", characterMode: true, character: "lumi" }));
      const model = yield* request("/api/bots/lumi/avatar/model/model3.json");
      assert.strictEqual(model.status, 200);
      const report = post({ stage: "model", message: "WebGL unsupported" });
      assert.strictEqual((yield* request("/api/bots/lumi/avatar-error", report)).status, 204);
      assert.strictEqual((yield* request("/api/bots/lumi/avatar-error")).status, 405);
      const none = yield* serveBots([]);
      assert.strictEqual((yield* none("/api/bots/lumi/avatar-error", report)).status, 401);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
