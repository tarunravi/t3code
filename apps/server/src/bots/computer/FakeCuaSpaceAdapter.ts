// @effect-diagnostics nodeBuiltinImport:off - The fake's loopback viewer server
// is the point of this file; nothing else needs node:http here.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import {
  BotComputerSpaceNotFoundError,
  type BotComputerAction,
  type BotComputerActionResult,
  type BotComputerScreenshot,
  type BotComputerSpaceSummary,
} from "@t3tools/bots/computer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";

/**
 * Deterministic in-memory adapter for unit/integration tests and UI
 * development on hosts without cua. `T3_BOT_COMPUTER_ADAPTER=fake` selects it.
 * `make` returns the service plus test handles (`calls`, `spaces`) so tests can
 * assert what the service asked the "host" to do; `layer` hides them.
 */

export interface FakeCall {
  readonly method: string;
  readonly spaceId?: string;
  readonly detail?: string;
}

const spaceIdFor = (name: string): BotComputerSpaceSummary["id"] =>
  `local:${name}` as BotComputerSpaceSummary["id"];

/** 1x1 PNG so `bot_computer_screenshot` exercises the real image path. */
const FAKE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const FAKE_VIEWER_PAGE = `<!doctype html><html><head><title>T3 fake Cua viewer</title></head>
<body data-fake-viewer="1"><div id="screen">fake space screen</div>
<script>
// The real cua viewer upgrades to a same-origin WebSocket carrying the ticket.
const ticket = location.hash.match(/ticket=([^&]+)/)?.[1] ?? "";
const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/viewer/ws?ticket=" + ticket);
ws.onmessage = (event) => { document.getElementById("screen").textContent = String(event.data); };
</script></body></html>`;

export const make = Effect.gen(function* () {
  const serviceScope = yield* Scope.Scope;
  const spaces = yield* Ref.make<Map<string, BotComputerSpaceSummary>>(new Map());
  const calls = yield* Ref.make<ReadonlyArray<FakeCall>>([]);
  const record = (call: FakeCall) => Ref.update(calls, (list) => [...list, call]);

  // Every request the proxy forwarded to the upstream viewer, for header
  // assertions: client credentials must be stripped, the cua ticket injected.
  const viewerRequests: Array<{
    readonly kind: "http" | "upgrade";
    readonly url: string;
    readonly headers: NodeHttp.IncomingHttpHeaders;
  }> = [];

  // A loopback HTTP+WS server stands in for `cua sb view`: a static page and a
  // WebSocket that accepts the upgrade, so the Slice-3 proxy can be tested end
  // to end without cua. Started lazily; released with the service scope.
  const viewerServer = yield* Ref.make<{ port: number; server: NodeHttp.Server } | null>(null);
  const viewerPort = Effect.gen(function* () {
    const existing = yield* Ref.get(viewerServer);
    if (existing !== null) return existing.port;
    const server = NodeHttp.createServer((req, res) => {
      viewerRequests.push({ kind: "http", url: req.url ?? "", headers: { ...req.headers } });
      if ((req.url ?? "").startsWith("/viewer/")) {
        res.writeHead(200, {
          "content-type": "text/html",
          // The real viewer sets its own state; the proxy must strip all of it.
          "set-cookie": "cua-session=secret; HttpOnly",
          "clear-site-data": '"cookies"',
        });
        res.end(FAKE_VIEWER_PAGE);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    const upgradeSockets = new Set<NodeNet.Socket>();
    server.on("upgrade", (req: NodeHttp.IncomingMessage, socket: NodeNet.Socket) => {
      // Upgraded sockets leave the server's connection tracking, so
      // `closeAllConnections` skips them — destroy them ourselves at release.
      upgradeSockets.add(socket);
      socket.once("close", () => upgradeSockets.delete(socket));
      viewerRequests.push({ kind: "upgrade", url: req.url ?? "", headers: { ...req.headers } });
      const key = req.headers["sec-websocket-key"] ?? "";
      const accept = NodeCrypto.createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      // One upstream→client frame ("ok") so tests can await a pumped message.
      socket.write(Uint8Array.from([0x81, 0x02, 0x6f, 0x6b]));
    });
    const port = yield* Effect.acquireRelease(
      Effect.callback<number>((resume) => {
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resume(
            Effect.succeed(typeof address === "object" && address !== null ? address.port : 0),
          );
        });
      }),
      () =>
        Effect.callback<void>((resume) => {
          // `close` waits for keep-alive sockets; `closeAllConnections` drops
          // them, but upgraded sockets are ours to destroy.
          for (const socket of upgradeSockets) socket.destroy();
          server.closeAllConnections();
          server.close(() => resume(Effect.void));
        }),
    ).pipe(Effect.provideService(Scope.Scope, serviceScope));
    yield* Ref.set(viewerServer, { port, server });
    return port;
  });

  const spaceOrNotFound = Effect.fn("FakeCuaSpaceAdapter.spaceOrNotFound")(function* (
    spaceId: string,
  ) {
    const current = yield* Ref.get(spaces);
    const space = current.get(spaceId);
    if (space === undefined) {
      return yield* new BotComputerSpaceNotFoundError({ spaceId });
    }
    return space;
  });

  const isAvailable = Effect.succeed({ ok: true } as const);

  const listSpaces = Effect.fn("FakeCuaSpaceAdapter.listSpaces")(function* (input?: {
    readonly labels?: Readonly<Record<string, string>>;
  }) {
    yield* record({ method: "listSpaces" });
    const wanted = input?.labels ?? {};
    const all = [...(yield* Ref.get(spaces)).values()];
    return all.filter((space) =>
      Object.entries(wanted).every(([key, value]) => space.labels[key] === value),
    );
  });

  const createSpace = Effect.fn("FakeCuaSpaceAdapter.createSpace")(function* (
    input: CuaSpaceAdapter.CuaCreateSpaceInput,
  ) {
    const id = spaceIdFor(input.name);
    const space: BotComputerSpaceSummary = {
      id,
      name: input.name,
      displayName: input.displayName ?? input.name,
      powerState: "running",
      host: input.target,
      image: input.image,
      kind: "container",
      network: input.network,
      labels: { ...input.labels },
    };
    yield* Ref.update(spaces, (current) => new Map(current).set(id, space));
    yield* record({ method: "createSpace", spaceId: id, detail: input.name });
    return space;
  });

  const setPower = Effect.fn("FakeCuaSpaceAdapter.setPower")(function* (
    spaceId: string,
    powerState: BotComputerSpaceSummary["powerState"],
  ) {
    const space = yield* spaceOrNotFound(spaceId);
    yield* Ref.update(spaces, (current) => new Map(current).set(spaceId, { ...space, powerState }));
  });

  const startSpace = Effect.fn("FakeCuaSpaceAdapter.startSpace")(function* (spaceId: string) {
    yield* record({ method: "startSpace", spaceId });
    yield* setPower(spaceId, "running");
  });

  const stopSpace = Effect.fn("FakeCuaSpaceAdapter.stopSpace")(function* (spaceId: string) {
    yield* record({ method: "stopSpace", spaceId });
    const space = yield* spaceOrNotFound(spaceId);
    // Mirrors the CLI adapter: containers suspend (disk survives), others stop.
    yield* setPower(spaceId, space.kind === "container" ? "suspended" : "stopped");
  });

  const deleteSpace = Effect.fn("FakeCuaSpaceAdapter.deleteSpace")(function* (spaceId: string) {
    yield* record({ method: "deleteSpace", spaceId });
    yield* spaceOrNotFound(spaceId);
    yield* Ref.update(spaces, (current) => {
      const next = new Map(current);
      next.delete(spaceId);
      return next;
    });
  });

  const setClipboardPolicy = Effect.fn("FakeCuaSpaceAdapter.setClipboardPolicy")(function* (
    spaceId: string,
    mode: "viewing" | "ask" | "off",
  ) {
    yield* spaceOrNotFound(spaceId);
    yield* record({ method: "setClipboardPolicy", spaceId, detail: mode });
  });

  const clearGuestClipboard = Effect.fn("FakeCuaSpaceAdapter.clearGuestClipboard")(
    function* (spaceId: string) {
      yield* spaceOrNotFound(spaceId);
      yield* record({ method: "clearGuestClipboard", spaceId });
      return { cleared: true };
    },
    Effect.orElseSucceed(() => ({ cleared: false })),
  );

  const getViewerUpstream = Effect.fn("FakeCuaSpaceAdapter.getViewerUpstream")(function* (input: {
    readonly spaceId: string;
    readonly viewOnly: boolean;
    readonly ttlSeconds: number;
  }) {
    yield* spaceOrNotFound(input.spaceId);
    yield* record({
      method: "getViewerUpstream",
      spaceId: input.spaceId,
      detail: input.viewOnly ? "view" : "control",
    });
    const port = yield* viewerPort;
    return {
      url: `http://127.0.0.1:${port}/viewer/#ticket=fake.${input.spaceId}.${input.viewOnly ? "view" : "control"}`,
      expiresAtUnix: Math.floor((yield* Clock.currentTimeMillis) / 1000) + input.ttlSeconds,
    };
  });

  const screenshot = Effect.fn("FakeCuaSpaceAdapter.screenshot")(function* (spaceId: string) {
    yield* spaceOrNotFound(spaceId);
    yield* record({ method: "screenshot", spaceId });
    const result: BotComputerScreenshot = {
      mimeType: "image/png",
      data: FAKE_PNG_BASE64,
      width: 1280,
      height: 800,
    };
    return result;
  });

  const act = Effect.fn("FakeCuaSpaceAdapter.act")(function* (
    spaceId: string,
    action: BotComputerAction,
  ) {
    yield* spaceOrNotFound(spaceId);
    yield* record({ method: "act", spaceId, detail: action.type });
    const out: BotComputerActionResult = { type: action.type, ok: true };
    return out;
  });

  const shell = Effect.fn("FakeCuaSpaceAdapter.shell")(function* (
    spaceId: string,
    command: string,
  ) {
    yield* spaceOrNotFound(spaceId);
    yield* record({ method: "shell", spaceId, detail: command });
    return { ok: true, output: `fake$ ${command}` };
  });

  const service = CuaSpaceAdapter.CuaSpaceAdapter.of({
    isAvailable,
    listSpaces,
    createSpace,
    startSpace,
    stopSpace,
    deleteSpace,
    setClipboardPolicy,
    clearGuestClipboard,
    getViewerUpstream,
    screenshot,
    act,
    shell,
  });
  return { service, spaces, calls, viewerRequests };
});

export const layer: Layer.Layer<CuaSpaceAdapter.CuaSpaceAdapter> = Layer.effect(
  CuaSpaceAdapter.CuaSpaceAdapter,
  Effect.map(make, (built) => built.service),
);
