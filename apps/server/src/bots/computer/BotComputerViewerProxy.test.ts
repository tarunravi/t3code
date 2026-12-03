// @effect-diagnostics globalFetch:off globalFetchInEffect:off - drives the real HTTP routes.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotComputerSpacePolicyError } from "@t3tools/bots/computer";
import {
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSessionId,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type AuthEnvironmentScope,
  type BotId,
  type Project,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient } from "effect/http";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as BotDatabase from "../BotDatabase.ts";
import * as BotMemory from "../BotMemory.ts";
import * as BotStore from "../BotStore.ts";
import * as BotHttp from "../http.ts";
import * as BotComputerService from "./BotComputerService.ts";
import * as BotComputerViewerProxy from "./BotComputerViewerProxy.ts";
import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";
import * as FakeCuaSpaceAdapter from "./FakeCuaSpaceAdapter.ts";
import type { OrchestrationV2AppThread } from "@t3tools/contracts";

const isSpacePolicy = Schema.is(BotComputerSpacePolicyError);

const makeSession = (
  id: string,
  scopes: ReadonlyArray<AuthEnvironmentScope>,
): EnvironmentAuth.AuthenticatedSession => ({
  sessionId: AuthSessionId.make(id),
  subject: "test",
  method: "browser-session-cookie",
  scopes,
});

const READ_SCOPES = [AuthOrchestrationReadScope];
const ALL_SCOPES = [AuthOrchestrationReadScope, AuthSettingsWriteScope, AuthPreviewOperateScope];

const post = (body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});

// The forked invalidation watcher resumes on the next scheduler slot.
const drainForked = Effect.yieldNow.pipe(Effect.andThen(Effect.yieldNow));

// ─── Service-level world: real store + service + proxy, fake adapter ─────────

const world = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-viewer-" });
  const revoked = yield* Deferred.make<void>();
  const fake = yield* FakeCuaSpaceAdapter.make;

  const basics = Layer.mergeAll(
    BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(":memory:"))),
    Layer.succeed(CuaSpaceAdapter.CuaSpaceAdapter, fake.service),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(null as never),
      sendToThread: () => Effect.succeed({ status: "queued" } as never),
    }),
    Layer.mock(SessionStore.SessionStore)({
      cookieName: "t3_session",
      legacyCookieName: undefined,
      awaitInvalidation: () => Deferred.await(revoked),
    }),
    FetchHttpClient.layer,
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const stack = BotComputerViewerProxy.layer.pipe(Layer.provideMerge(BotComputerService.layer));
  const context = yield* Layer.build(stack.pipe(Layer.provideMerge(basics)));

  const store = Context.get(context, BotStore.BotStore);
  const newBot = (handle: string) =>
    store.create({
      handle,
      name: handle,
      rolePrompt: "test",
      main: false,
      character: "kai",
      memoryRoot: path.join(root, handle),
    });

  return {
    fake,
    revoked,
    root,
    path,
    store,
    newBot,
    proxy: Context.get(context, BotComputerViewerProxy.BotComputerViewerProxy),
    service: Context.get(context, BotComputerService.BotComputerService),
  };
});

it.layer(NodeServices.layer)("bot computer viewer sessions", (it) => {
  it.effect("watch mints a view-only upstream; control needs the caller's takeover", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const bot = yield* w.newBot("kai");
        yield* w.service.attach(bot);
        const session = makeSession("s1", READ_SCOPES);

        const watch = yield* w.proxy.mint({ bot, session, mode: "watch" });
        assert.strictEqual(watch.mode, "watch");
        assert.match(watch.url, /^\/api\/bots\/kai\/computer\/viewer\/s\//u);
        assert.include(watch.hash, `ticket=${watch.viewerSessionId}`);
        // The upstream carries `fake.<space>.view`; none of it reaches the client.
        assert.notInclude(watch.hash, "fake.");
        assert.notInclude(watch.url, "127.0.0.1");

        const refused = yield* w.proxy.mint({ bot, session, mode: "control" }).pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(refused));

        yield* w.service.takeControl(bot);
        yield* w.proxy.markTakeoverOwner(bot.id, session.sessionId);
        const stolen = yield* w.proxy
          .mint({
            bot,
            session: makeSession("s2", [AuthPreviewOperateScope]),
            mode: "control",
          })
          .pipe(Effect.flip);
        assert.isTrue(isSpacePolicy(stolen));

        const control = yield* w.proxy.mint({ bot, session, mode: "control" });
        assert.strictEqual(control.mode, "control");
        const details = (yield* Ref.get(w.fake.calls))
          .filter((call) => call.method === "getViewerUpstream")
          .map((call) => call.detail);
        assert.deepStrictEqual(details, ["view", "control"]);
      }),
    ),
  );

  it.effect("expired sessions die on the sweeper pass", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const bot = yield* w.newBot("kai");
        yield* w.service.attach(bot);
        yield* w.proxy.mint({
          bot,
          session: makeSession("s1", READ_SCOPES),
          mode: "watch",
          ttlSeconds: 60,
        });
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 1);
        yield* TestClock.adjust("61 seconds");
        yield* w.proxy.sweep;
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 0);
      }),
    ),
  );

  it.effect("a generation bump kills watch and control sessions on the sweeper", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const bot = yield* w.newBot("kai");
        yield* w.service.attach(bot);
        const session = makeSession("s1", ALL_SCOPES);
        yield* w.proxy.mint({ bot, session, mode: "watch" });

        yield* w.service.takeControl(bot); // generation++ — the watch session is stale
        yield* w.proxy.markTakeoverOwner(bot.id, session.sessionId);
        yield* w.proxy.mint({ bot, session, mode: "control" });
        yield* w.proxy.sweep;
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 1);

        yield* w.service.handBack(bot); // generation++ — the control session is stale
        yield* w.proxy.sweep;
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 0);
      }),
    ),
  );

  it.effect("parent auth-session invalidation kills sessions", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const bot = yield* w.newBot("kai");
        yield* w.service.attach(bot);
        yield* w.proxy.mint({ bot, session: makeSession("s1", READ_SCOPES), mode: "watch" });
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 1);
        yield* Deferred.succeed(w.revoked, undefined);
        yield* drainForked;
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 0);
      }),
    ),
  );

  it.effect("detach and space rebind kill sessions through the sweep", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const bot = yield* w.newBot("kai");
        yield* w.service.attach(bot);
        yield* w.proxy.mint({ bot, session: makeSession("s1", READ_SCOPES), mode: "watch" });
        yield* w.service.detach(bot);
        yield* w.proxy.sweep;
        assert.strictEqual(yield* w.proxy.sessionCount(bot.id), 0);
      }),
    ),
  );
});

// ─── End to end: real router + fake loopback viewer ──────────────────────────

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

const serve = Effect.fn("BotComputerViewerProxy.test.serve")(function* (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-viewer-" });
  const revoked = yield* Deferred.make<void>();
  const fake = yield* FakeCuaSpaceAdapter.make;

  const basics = Layer.mergeAll(
    BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(":memory:"))),
    BotMemory.layer,
    ServerConfig.layerTest("/tmp", { prefix: "t3-bot-viewer-" }),
    yield* orchestrator,
    Layer.mock(ProjectService.ProjectService)({
      bootstrap: () =>
        Effect.succeed({ created: true, project: { id: ProjectId.make("proj") } as Project }),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
    Layer.mock(EnvironmentAuth.EnvironmentAuth)({
      // `x-test-session`/`x-test-scopes` let a test act as a second session or
      // a narrower scope set without standing up a second server.
      authenticateHttpRequest: (request) =>
        Effect.succeed(
          makeSession(
            request.headers["x-test-session"] ?? "s-main",
            request.headers["x-test-scopes"] === "none" ? [] : scopes,
          ),
        ),
      authenticateWebSocketUpgrade: (request) =>
        Effect.succeed(
          makeSession(
            request.headers["x-test-session"] ?? "s-main",
            request.headers["x-test-scopes"] === "none" ? [] : scopes,
          ),
        ),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(null as never),
      sendToThread: () => Effect.succeed({ status: "queued" } as never),
    }),
    Layer.mock(SessionStore.SessionStore)({
      cookieName: "t3_session",
      legacyCookieName: undefined,
      awaitInvalidation: () => Deferred.await(revoked),
    }),
    Layer.succeed(CuaSpaceAdapter.CuaSpaceAdapter, fake.service),
    FetchHttpClient.layer,
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const stack = BotComputerViewerProxy.layer.pipe(Layer.provideMerge(BotComputerService.layer));
  const context = yield* Layer.build(stack.pipe(Layer.provideMerge(basics)));
  yield* Layer.build(
    HttpRouter.serve(BotHttp.layer, { disableLogger: true, disableListenLog: true }),
  ).pipe(Effect.provide(context));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const base = `http://${host}:${address.port}`;
  const request = (path: string, init?: RequestInit) =>
    Effect.promise(() =>
      fetch(`${base}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(init?.headers as Record<string, string> | undefined),
        },
      }),
    );

  return {
    fake,
    revoked,
    request,
    base,
    root,
    store: Context.get(context, BotStore.BotStore),
    proxy: Context.get(context, BotComputerViewerProxy.BotComputerViewerProxy),
  };
});

const newBot = (store: BotStore.BotStore["Service"], root: string, handle: string) =>
  store.create({
    handle,
    name: handle,
    rolePrompt: "test",
    main: false,
    character: "kai",
    memoryRoot: `${root}/${handle}`,
  });

const openWebSocket = (url: string) =>
  Effect.gen(function* () {
    const firstMessage = Promise.withResolvers<string>();
    const ws = yield* Effect.callback<WebSocket>((resume) => {
      const socket = new WebSocket(url);
      socket.onmessage = (event) => firstMessage.resolve(String(event.data));
      socket.onopen = () => resume(Effect.succeed(socket));
      socket.onerror = () => resume(Effect.die(new Error(`ws open failed: ${url}`)));
      return Effect.sync(() => socket.close());
    }).pipe(Effect.timeout("8 seconds"));
    return {
      ws,
      firstMessage: Effect.promise(() => firstMessage.promise).pipe(Effect.timeout("8 seconds")),
    };
  });

const json = (response: Response) =>
  Effect.promise(async () => (await response.json()) as Record<string, unknown>);

it.live("control-plane routes enforce their scopes", () =>
  Effect.gen(function* () {
    const w = yield* serve(READ_SCOPES);
    const bot = yield* newBot(w.store, w.root, "kai");
    assert.isDefined(bot);

    // settings writes
    assert.strictEqual((yield* w.request("/api/bots/kai/computer/attach", post({}))).status, 401);
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/power", post({ action: "stop" }))).status,
      401,
    );
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/reset", post({ confirm: true }))).status,
      401,
    );
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer", { method: "DELETE" })).status,
      401,
    );
    // preview operate
    assert.strictEqual((yield* w.request("/api/bots/kai/computer/takeover", post({}))).status, 401);
    assert.strictEqual((yield* w.request("/api/bots/kai/computer/handback", post({}))).status, 401);
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/cancel-takeover", post({}))).status,
      401,
    );
    // read scope is enough for status, spaces, and a watch ticket
    assert.strictEqual((yield* w.request("/api/bots/kai/computer")).status, 200);
    assert.strictEqual((yield* w.request("/api/bots/spaces")).status, 200);
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/viewer-ticket", post({ mode: "watch" }))).status,
      409, // read scope passes auth; the detached binding refuses at 409
    );
    // a control ticket still needs preview operate
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/viewer-ticket", post({ mode: "control" }))).status,
      401,
    );

    const noScopes = { headers: { "x-test-scopes": "none" } };
    assert.strictEqual((yield* w.request("/api/bots/spaces", noScopes)).status, 401);
    assert.strictEqual((yield* w.request("/api/bots/kai/computer", noScopes)).status, 401);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("attach → takeover → proxied viewer → handback revokes and closes the socket", () =>
  Effect.gen(function* () {
    const w = yield* serve(ALL_SCOPES);
    yield* newBot(w.store, w.root, "kai");

    const attach = yield* w.request("/api/bots/kai/computer/attach", post({}));
    assert.strictEqual(attach.status, 200);
    const attachBody = yield* json(attach);
    const snapshot = attachBody.snapshot as { controlState: string; space: { id: string } | null };
    assert.strictEqual(snapshot.controlState, "ready");
    const spaceId = snapshot.space?.id ?? "";
    assert.isTrue(spaceId.startsWith("local:"));

    const takeover = yield* w.request("/api/bots/kai/computer/takeover", post({}));
    assert.strictEqual(takeover.status, 200);
    const { snapshot: held, viewer } = (yield* json(takeover)) as {
      snapshot: { controlState: string };
      viewer: {
        viewerSessionId: string;
        url: string;
        hash: string;
        mode: string;
        expiresAtUnix: number;
      };
    };
    assert.strictEqual(held.controlState, "human_control");
    assert.strictEqual(viewer.mode, "control");
    assert.match(viewer.url, /^\/api\/bots\/kai\/computer\/viewer\/s\/[\w-]+\/$/u);
    assert.include(viewer.hash, `ticket=${viewer.viewerSessionId}`);
    // The cua ticket and the loopback host never reach the client.
    assert.notInclude(JSON.stringify(viewer), "fake.");
    assert.notInclude(JSON.stringify(viewer), "127.0.0.1");

    // The mount serves the upstream page with credentials stripped in both directions.
    const mount = yield* w.request(viewer.url);
    assert.strictEqual(mount.status, 200);
    const html = yield* Effect.promise(() => mount.text());
    assert.include(html, "data-fake-viewer");
    assert.include(html, `${viewer.url}ws`); // "/viewer/ws" rewritten onto the mount
    assert.include(html, `ticket=${viewer.viewerSessionId}`); // sid, not the cua ticket
    assert.notInclude(html, `fake.${spaceId}`);
    assert.strictEqual(mount.headers.get("set-cookie"), null);
    assert.strictEqual(mount.headers.get("clear-site-data"), null);
    assert.include(mount.headers.get("content-security-policy") ?? "", "frame-ancestors 'self'");

    const upstreamPage = w.fake.viewerRequests.find(
      (entry) => entry.kind === "http" && entry.url.startsWith("/viewer/"),
    );
    assert.isDefined(upstreamPage);
    if (upstreamPage === undefined) return;
    const ticketQuery = new URL(`http://loop${upstreamPage.url}`).searchParams.get("ticket");
    assert.strictEqual(ticketQuery, `fake.${spaceId}.control`);
    assert.strictEqual(upstreamPage.headers.authorization, `Bearer fake.${spaceId}.control`);
    assert.strictEqual(upstreamPage.headers.cookie, undefined);

    // WebSocket: the client's sid stays on our side; upstream sees the cua ticket.
    const wsUrl = `${w.base.replace("http", "ws")}${viewer.url}ws?ticket=${viewer.viewerSessionId}&wsTicket=minted&dpop=proof`;
    const { ws, firstMessage } = yield* openWebSocket(wsUrl);
    assert.strictEqual(yield* firstMessage, "ok"); // a frame pumped upstream → client
    const upgrade = w.fake.viewerRequests.find((entry) => entry.kind === "upgrade");
    assert.isDefined(upgrade);
    if (upgrade === undefined) return;
    const upgradeQuery = new URL(`http://loop${upgrade.url}`).searchParams;
    assert.strictEqual(upgradeQuery.get("ticket"), `fake.${spaceId}.control`);
    assert.strictEqual(upgradeQuery.get("wsTicket"), null);
    assert.strictEqual(upgradeQuery.get("dpop"), null);
    assert.strictEqual(upgrade.headers.authorization, `Bearer fake.${spaceId}.control`);
    assert.strictEqual(upgrade.headers.cookie, undefined);

    const closed = Effect.promise<void>(
      () =>
        new Promise((resolve) => {
          ws.onclose = () => resolve();
          ws.onerror = () => resolve();
        }),
    ).pipe(Effect.timeout("8 seconds"), Effect.asVoid);
    const handback = yield* w.request("/api/bots/kai/computer/handback", post({ note: "done" }));
    assert.strictEqual(handback.status, 200);
    yield* closed; // the generation bump killed the session and its sockets
    assert.strictEqual((yield* w.request(viewer.url)).status, 404);
    assert.strictEqual(
      (yield* w.request("/api/bots/kai/computer/viewer-ticket", post({ mode: "control" }))).status,
      403, // no active takeover anymore
    );
    const status = yield* w.request("/api/bots/kai/computer");
    const statusBody = yield* json(status);
    assert.strictEqual((statusBody.snapshot as { controlState: string }).controlState, "ready");
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("watch tickets are view-only, opaque, and bound to the minting session", () =>
  Effect.gen(function* () {
    const w = yield* serve(ALL_SCOPES);
    yield* newBot(w.store, w.root, "kai");
    yield* w.request("/api/bots/kai/computer/attach", post({}));

    const ticket = yield* w.request(
      "/api/bots/kai/computer/viewer-ticket",
      post({ mode: "watch" }),
    );
    assert.strictEqual(ticket.status, 200);
    const { viewer } = (yield* json(ticket)) as {
      viewer: { viewerSessionId: string; url: string; hash: string; mode: string };
    };
    assert.strictEqual(viewer.mode, "watch");
    assert.notInclude(JSON.stringify(viewer), "fake.");
    const upstreamCalls = (yield* Ref.get(w.fake.calls)).filter(
      (call) => call.method === "getViewerUpstream",
    );
    assert.deepStrictEqual(
      upstreamCalls.map((call) => call.detail),
      ["view"],
    );

    // Bare mount root redirects to the trailing-slash mount so relative assets work.
    const bare = yield* w.request(viewer.url.slice(0, -1), { redirect: "manual" });
    assert.strictEqual(bare.status, 307);
    assert.include(bare.headers.get("location") ?? "", "/viewer/s/");

    // A different auth session and a different bot handle both miss the sid.
    const stolen = yield* w.request(viewer.url, { headers: { "x-test-session": "s-other" } });
    assert.strictEqual(stolen.status, 404);
    assert.strictEqual((yield* w.request(viewer.url.replace("/kai/", "/lumi/"))).status, 404);

    const page = yield* w.request(viewer.url);
    assert.strictEqual(page.status, 200);
    const html = yield* Effect.promise(() => page.text());
    assert.notInclude(html, "fake.");

    // Auth-session revocation kills the session even without a generation bump.
    yield* Deferred.succeed(w.revoked, undefined);
    yield* drainForked;
    assert.strictEqual((yield* w.request(viewer.url)).status, 404);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
