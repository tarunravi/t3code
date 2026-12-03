// Ticketed viewer proxy: an opaque 256-bit viewerSessionId gates the cua HTML5
// viewer so the cua ticket and its loopback upstream never leave the server.
// Sessions die on TTL expiry, auth-session invalidation, and generation
// mismatch (checked on connect and by a sweeper fiber).
import {
  BotComputerSpacePolicyError,
  type BotComputerToolError,
  type BotComputerViewerTicket,
  type BotComputerViewerMode,
} from "@t3tools/bots/computer";
import {
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  type AuthSessionId,
  type BotId,
  type EnvironmentAuthInvalidError,
  type EnvironmentInternalError,
  type EnvironmentScopeRequiredError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientRequest,
  HttpMethod,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";

import { authenticateMediaRequest, failEnvironmentScopeRequired } from "../../auth/http.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as BotStore from "../BotStore.ts";
import * as BotComputerService from "./BotComputerService.ts";
import { upstreamWebSocketConstructor } from "../../device/DeviceHubProxy.ts";

const MAX_SESSION_TTL_SECONDS = 15 * 60;
const SWEEP_INTERVAL = Duration.millis(1500);

type ServiceError = BotStore.BotStoreError | BotComputerToolError;

type ViewerRoute = {
  readonly handle: string;
  readonly sid: string;
  readonly rest: string;
};

interface ParsedUpstream {
  /** "http://127.0.0.1:PORT" — no path, no fragment. */
  readonly base: string;
  /** Viewer root on the upstream, no trailing slash ("/viewer"). */
  readonly path: string;
  /** The cua ticket out of the URL fragment; never leaves this process. */
  readonly ticket: string | null;
  /** Non-ticket fragment params ("&clipboard=0&files=.."), replayed to the client. */
  readonly fragRest: string;
}

interface ViewerSession {
  readonly id: string;
  readonly authSessionId: AuthSessionId;
  readonly proofKeyThumbprint?: string;
  readonly botId: BotId;
  readonly botHandle: string;
  readonly spaceId: string;
  readonly mode: BotComputerViewerMode;
  readonly generation: number;
  readonly upstream: ParsedUpstream;
  readonly expiresAtUnix: number;
  /** Same-origin mount path clients load, trailing slash included. */
  readonly mountPath: string;
  /** Completes when the session is killed; races every open connection. */
  readonly closed: Deferred.Deferred<void>;
  /** Open WS connections, for `viewerActive` reporting. */
  readonly connections: Ref.Ref<number>;
}

const parseUpstream = (raw: string): ParsedUpstream => {
  const parsed = new URL(raw);
  const parts = parsed.hash
    .replace(/^#/, "")
    .split("&")
    .filter((part) => part !== "");
  let ticket: string | null = null;
  const kept: Array<string> = [];
  for (const part of parts) {
    if (part.startsWith("ticket=")) ticket = part.slice("ticket=".length);
    else kept.push(part);
  }
  const path = parsed.pathname.replace(/\/+$/u, "");
  return {
    base: parsed.origin,
    path: path === "" ? "/viewer" : path,
    ticket,
    fragRest: kept.length > 0 ? `&${kept.join("&")}` : "",
  };
};

const newViewerSessionId = () =>
  Buffer.from(SecureRandom.randomBytesUnsafe(32)).toString("base64url");

const nowSeconds = () =>
  Effect.map(DateTime.now, (now) => Math.floor(DateTime.toEpochMillis(now) / 1000));

/** A session stays live only while the lock still looks exactly like mint time. */
const sessionAlive = (
  session: ViewerSession,
  snapshot: {
    readonly controlState: string;
    readonly generation: number;
    readonly space: { readonly id: string } | null;
  },
) =>
  snapshot.controlState !== "detached" &&
  snapshot.space?.id === session.spaceId &&
  snapshot.generation === session.generation &&
  (session.mode !== "control" || snapshot.controlState === "human_control");

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "cookie",
  "authorization",
  "dpop",
  "content-length",
  "accept-encoding",
  "referer",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-forwarded-for",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "transfer-encoding",
  "connection",
  "content-length",
  "set-cookie",
  "clear-site-data",
  "content-security-policy",
  "content-security-policy-report-only",
]);

const TEXTUAL = /^(?:text\/|application\/(?:json|javascript|xhtml|xml)|image\/svg)/iu;

// The viewer page needs its own scripts and the same-origin ws the proxy serves.
const VIEWER_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'self'";

const pumpFrames =
  /* Frame pumping runs continuously; a span per frame stream adds no diagnostic value. */
  Effect.fnUntraced(function* (source: Socket.Socket, sink: Socket.Writer) {
    const { pull } = yield* source.reader;
    while (true) {
      yield* sink.writeAll(yield* pull);
    }
  });

export class BotComputerViewerProxy extends Context.Service<
  BotComputerViewerProxy,
  {
    /** Mint a viewer session for `bot`; control mode needs the caller's takeover. */
    readonly mint: (input: {
      readonly bot: BotStore.StoredBot;
      readonly session: EnvironmentAuth.AuthenticatedSession;
      readonly mode: BotComputerViewerMode;
      readonly ttlSeconds?: number;
    }) => Effect.Effect<BotComputerViewerTicket, ServiceError>;
    /** The auth session that took over through the HTTP plane, when one did. */
    readonly controlOwner: (botId: BotId) => Effect.Effect<AuthSessionId | null>;
    /** Called right after a successful service.takeControl through the routes. */
    readonly markTakeoverOwner: (botId: BotId, authSessionId: AuthSessionId) => Effect.Effect<void>;
    /** Kill every viewer session for the bot and clear its takeover owner. */
    readonly revokeForBot: (botId: BotId) => Effect.Effect<void>;
    /** True while any of the bot's sessions has an open viewer socket. */
    readonly hasActiveViewers: (botId: BotId) => Effect.Effect<boolean>;
    /** Live (not-yet-killed) sessions for the bot; tests assert invalidation on it. */
    readonly sessionCount: (botId: BotId) => Effect.Effect<number>;
    /** One expiry + generation + binding pass; the sweeper fiber and tests call it. */
    readonly sweep: Effect.Effect<void>;
    /** Auth + session validation + the HTTP/WS proxy for the viewer mount. */
    readonly handle: (
      route: ViewerRoute,
    ) => Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      EnvironmentAuthInvalidError | EnvironmentScopeRequiredError | EnvironmentInternalError,
      HttpServerRequest.HttpServerRequest | EnvironmentAuth.EnvironmentAuth | Scope.Scope
    >;
  }
>()("t3/bots/computer/BotComputerViewerProxy") {}

const make = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;
  const store = yield* BotStore.BotStore;
  const computers = yield* BotComputerService.BotComputerService;
  const httpClient = yield* HttpClient.HttpClient;
  const serviceScope = yield* Effect.scope;

  const bySid = yield* Ref.make<Map<string, ViewerSession>>(new Map());
  const controlOwners = yield* Ref.make<Map<BotId, AuthSessionId>>(new Map());

  const kill = Effect.fn("BotComputerViewerProxy.kill")(function* (sid: string) {
    const removed = yield* Ref.modify(bySid, (current) => {
      const session = current.get(sid);
      if (session === undefined) return [null, current] as const;
      const next = new Map(current);
      next.delete(sid);
      return [session, next] as const;
    });
    if (removed !== null) {
      yield* Deferred.complete(removed.closed, Effect.void);
    }
  });

  const revokeForBot = Effect.fn("BotComputerViewerProxy.revokeForBot")(function* (botId: BotId) {
    yield* Ref.update(controlOwners, (current) => {
      const next = new Map(current);
      next.delete(botId);
      return next;
    });
    const doomed = [...(yield* Ref.get(bySid)).values()].filter((entry) => entry.botId === botId);
    yield* Effect.forEach(doomed, (entry) => kill(entry.id), { discard: true });
  });

  const mint = Effect.fn("BotComputerViewerProxy.mint")(function* (input: {
    readonly bot: BotStore.StoredBot;
    readonly session: EnvironmentAuth.AuthenticatedSession;
    readonly mode: BotComputerViewerMode;
    readonly ttlSeconds?: number;
  }) {
    const snapshot = yield* computers.snapshot(input.bot);
    if (input.mode === "control") {
      const owner = (yield* Ref.get(controlOwners)).get(input.bot.id) ?? null;
      if (snapshot.controlState !== "human_control" || owner !== input.session.sessionId) {
        return yield* new BotComputerSpacePolicyError({
          spaceId: snapshot.space?.id ?? "",
          reason: "Control viewer sessions require your own active takeover; call takeover first.",
        });
      }
    }
    const ttlSeconds = Math.max(
      1,
      Math.min(input.ttlSeconds ?? MAX_SESSION_TTL_SECONDS, MAX_SESSION_TTL_SECONDS),
    );
    const upstream = yield* computers.getViewerUpstream(input.bot, {
      // Watch sessions get the view-only upstream ticket: cua strips control
      // there, since filtering input frames mid-protocol is not practical.
      viewOnly: input.mode === "watch",
      ttlSeconds,
    });
    const now = yield* nowSeconds();
    const sid = newViewerSessionId();
    const session: ViewerSession = {
      id: sid,
      authSessionId: input.session.sessionId,
      ...(input.session.proofKeyThumbprint !== undefined
        ? { proofKeyThumbprint: input.session.proofKeyThumbprint }
        : {}),
      botId: input.bot.id,
      botHandle: input.bot.handle,
      spaceId: snapshot.space?.id ?? "",
      mode: input.mode,
      generation: snapshot.generation,
      upstream: parseUpstream(upstream.url),
      expiresAtUnix: Math.min(now + ttlSeconds, upstream.expiresAtUnix),
      mountPath: `/api/bots/${input.bot.handle}/computer/viewer/s/${sid}/`,
      closed: yield* Deferred.make<void>(),
      connections: yield* Ref.make(0),
    };
    yield* Ref.update(bySid, (current) => new Map(current).set(sid, session));
    // Parent auth-session revocation or expiry kills the viewer session too.
    // Forked into the layer scope, not the request's: the watcher must outlive
    // the mint call that created it.
    yield* sessions
      .awaitInvalidation(session.authSessionId, session.proofKeyThumbprint)
      .pipe(Effect.andThen(kill(sid)), Effect.ignore, Effect.forkIn(serviceScope));
    return {
      viewerSessionId: sid,
      url: session.mountPath,
      hash: `ticket=${sid}${session.upstream.fragRest}`,
      mode: input.mode,
      expiresAtUnix: session.expiresAtUnix,
    } satisfies BotComputerViewerTicket;
  });

  const liveSession = Effect.fn("BotComputerViewerProxy.liveSession")(function* (sid: string) {
    const session = (yield* Ref.get(bySid)).get(sid);
    if (session === undefined) return null;
    if ((yield* nowSeconds()) >= session.expiresAtUnix) {
      yield* kill(sid);
      return null;
    }
    return session;
  });

  const sweep = Effect.gen(function* () {
    const byBot = new Map<BotId, Array<ViewerSession>>();
    for (const session of (yield* Ref.get(bySid)).values()) {
      const list = byBot.get(session.botId) ?? [];
      list.push(session);
      byBot.set(session.botId, list);
    }
    const now = yield* nowSeconds();
    yield* Effect.forEach(
      byBot,
      Effect.fnUntraced(function* ([botId, entries]) {
        const bot = yield* store.get(botId).pipe(Effect.orElseSucceed(() => null));
        const snapshot =
          bot === null
            ? null
            : yield* computers.snapshot(bot).pipe(Effect.orElseSucceed(() => null));
        if (snapshot !== null && snapshot.controlState !== "human_control") {
          yield* Ref.update(controlOwners, (current) => {
            const next = new Map(current);
            next.delete(botId);
            return next;
          });
        }
        for (const session of entries) {
          if (
            now >= session.expiresAtUnix ||
            snapshot === null ||
            !sessionAlive(session, snapshot)
          ) {
            yield* kill(session.id);
          }
        }
      }),
      { discard: true },
    );
  });

  // The backstop for handbacks, expiry and rebinds that did not come through
  // these routes — generation drift kills every affected session.
  yield* Effect.repeat(
    sweep.pipe(
      Effect.catchCause((cause) => Effect.logDebug("bot computer viewer sweep failed", { cause })),
    ),
    Schedule.fixed(SWEEP_INTERVAL),
  ).pipe(Effect.forkScoped);

  const controlOwner = (botId: BotId) =>
    Effect.map(Ref.get(controlOwners), (current) => current.get(botId) ?? null);

  const markTakeoverOwner = (botId: BotId, authSessionId: AuthSessionId) =>
    Ref.update(controlOwners, (current) => new Map(current).set(botId, authSessionId));

  const hasActiveViewers = Effect.fn("BotComputerViewerProxy.hasActiveViewers")(function* (
    botId: BotId,
  ) {
    for (const session of (yield* Ref.get(bySid)).values()) {
      if (session.botId === botId && (yield* Ref.get(session.connections)) > 0) return true;
    }
    return false;
  });

  const sessionCount = Effect.fn("BotComputerViewerProxy.sessionCount")(function* (botId: BotId) {
    let count = 0;
    for (const session of (yield* Ref.get(bySid)).values()) {
      if (session.botId === botId) count += 1;
    }
    return count;
  });

  /** `<mount><rest>` maps under the upstream viewer root; auth params never cross. */
  const upstreamUrlFor = (
    session: ViewerSession,
    rest: string,
    incoming: URLSearchParams,
  ): string => {
    const query = new URLSearchParams(incoming);
    query.delete("wsTicket");
    query.delete("dpop");
    if (session.upstream.ticket !== null) query.set("ticket", session.upstream.ticket);
    else query.delete("ticket");
    const path = rest === "" ? `${session.upstream.path}/` : `${session.upstream.path}/${rest}`;
    const search = query.size > 0 ? `?${query.toString()}` : "";
    return `${session.upstream.base}${path}${search}`;
  };

  const forwardRequestHeaders = (
    request: HttpServerRequest.HttpServerRequest,
    session: ViewerSession,
  ) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (DROPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
      headers[name] = value;
    }
    // Bodies may be rewritten, so take them uncompressed.
    headers["accept-encoding"] = "identity";
    if (request.headers.origin !== undefined) headers.origin = session.upstream.base;
    // The upstream's own credential replaces anything the client sent.
    if (session.upstream.ticket !== null) {
      headers.authorization = `Bearer ${session.upstream.ticket}`;
    }
    return headers;
  };

  /**
   * Rewrites references to the upstream viewer root inside text bodies:
   * absolute `ws(s)://`/`http(s)://` URLs (e.g. a media ticket's wsUrl) and
   * quoted root-absolute paths ("/viewer/ws") both land back on the mount.
   */
  const rewriteTextBody = (
    body: string,
    session: ViewerSession,
    request: HttpServerRequest.HttpServerRequest,
  ): string => {
    const url = requestUrl(request);
    const host = Option.isSome(url) ? url.value.host : (request.headers.host ?? "localhost");
    const secure = Option.isSome(url) && url.value.protocol === "https:";
    const wsOrigin = `${secure ? "wss" : "ws"}://${host}${session.mountPath}`;
    const upstreamHost = new URL(session.upstream.base).host;
    const viewerRoot = session.upstream.path;
    let out = body;
    for (const scheme of ["wss", "ws"]) {
      out = out.replaceAll(`${scheme}://${upstreamHost}${viewerRoot}/`, wsOrigin);
    }
    for (const scheme of ["https", "http"]) {
      out = out.replaceAll(`${scheme}://${upstreamHost}${viewerRoot}/`, session.mountPath);
    }
    // Root-absolute quoted references: "/viewer/ws", '/viewer/api/...`.
    out = out.replaceAll(`"${viewerRoot}/`, `"${session.mountPath}`);
    out = out.replaceAll(`'${viewerRoot}/`, `'${session.mountPath}`);
    out = out.replaceAll(`\`${viewerRoot}/`, `\`${session.mountPath}`);
    return out;
  };

  /**
   * The page's client-side ticket lookup gets the sid, not the cua ticket —
   * the proxy swaps it back on every upstream request.
   */
  const injectTicketShim = (html: string, session: ViewerSession): string => {
    const shim =
      `<script>(function(){if(!location.hash.includes("ticket=")){history.replaceState(null,"",` +
      `location.pathname+location.search+${JSON.stringify(`#ticket=${session.id}${session.upstream.fragRest}`).replace(/</gu, "\\u003c")})}})();</script>`;
    const head = /<head[^>]*>/iu.exec(html);
    return head !== null
      ? html.slice(0, head.index + head[0].length) + shim + html.slice(head.index + head[0].length)
      : shim + html;
  };

  const proxyWebSocket = Effect.fn("BotComputerViewerProxy.proxyWebSocket")(function* (
    request: HttpServerRequest.HttpServerRequest,
    session: ViewerSession,
    upstreamUrl: string,
  ) {
    const transport = NodeHttpServerRequest.toIncomingMessage(request).socket;
    const upgraded = yield* request.upgrade.pipe(Effect.option);
    if (Option.isNone(upgraded)) {
      transport.destroy();
      return HttpServerResponse.empty();
    }
    const client = upgraded.value;
    const upstream = yield* Socket.makeWebSocket(upstreamUrl, {
      openTimeout: "10 seconds",
      ...(session.upstream.ticket !== null
        ? { headers: { authorization: `Bearer ${session.upstream.ticket}` } }
        : {}),
      ...(request.headers["sec-websocket-protocol"] !== undefined
        ? {
            protocols: request.headers["sec-websocket-protocol"]
              .split(",")
              .map((entry) => entry.trim())
              .filter((entry) => entry !== ""),
          }
        : {}),
    }).pipe(Effect.provide(upstreamWebSocketConstructor), Effect.option);
    if (Option.isNone(upstream)) {
      transport.destroy();
      return HttpServerResponse.empty();
    }
    yield* Ref.update(session.connections, (count) => count + 1);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const writeToClient = yield* client.writer;
        const writeToUpstream = yield* upstream.value.writer;
        return yield* Effect.raceFirst(
          pumpFrames(upstream.value, writeToClient),
          pumpFrames(client, writeToUpstream),
        );
      }),
    ).pipe(
      Effect.raceFirst(Deferred.await(session.closed)),
      // Losing the race to `session.closed` is a normal completion: the raw
      // socket must be torn down here, not in an interruption handler.
      Effect.ensuring(
        Effect.andThen(
          Effect.sync(() => transport.destroy()),
          Ref.update(session.connections, (count) => count - 1),
        ),
      ),
      Effect.ignoreCause,
    );
    return HttpServerResponse.empty();
  });

  const proxyHttp = Effect.fn("BotComputerViewerProxy.proxyHttp")(function* (
    request: HttpServerRequest.HttpServerRequest,
    session: ViewerSession,
    upstreamUrl: string,
  ) {
    const scopedClient = HttpClient.withScope(httpClient);
    const method = request.method;
    if (!HttpMethod.isHttpMethod(method)) {
      return HttpServerResponse.text("Method Not Allowed", { status: 405 });
    }
    const upstreamRequest = HttpClientRequest.make(method)(upstreamUrl).pipe(
      HttpClientRequest.setHeaders(forwardRequestHeaders(request, session)),
      method === "GET" || method === "HEAD"
        ? (self) => self
        : HttpClientRequest.bodyStream(request.stream, {
            contentType: request.headers["content-type"],
          }),
    );
    const response = yield* scopedClient.execute(upstreamRequest).pipe(Effect.option);
    if (Option.isNone(response)) {
      return HttpServerResponse.text("Bad Gateway", { status: 502 });
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.value.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name) && value !== undefined) headers[name] = value;
    }
    headers["cache-control"] = "no-store, no-transform";
    headers["x-content-type-options"] = "nosniff";
    const contentType = headers["content-type"] ?? "";
    if (TEXTUAL.test(contentType)) {
      // Small enough to buffer: viewer assets and API replies, never frames.
      let body = yield* response.value.text.pipe(Effect.orElseSucceed(() => ""));
      body = rewriteTextBody(body, session, request);
      if (contentType.startsWith("text/html")) {
        headers["content-security-policy"] = VIEWER_CSP;
        body = injectTicketShim(body, session);
      }
      return HttpServerResponse.text(body, {
        status: response.value.status,
        headers,
        contentType,
      });
    }
    return HttpServerResponse.stream(
      response.value.stream.pipe(Stream.interruptWhen(Deferred.await(session.closed))),
      {
        status: response.value.status,
        headers,
        ...(contentType !== "" ? { contentType } : {}),
      },
    );
  });

  const handle = Effect.fn("BotComputerViewerProxy.handle")(function* (route: ViewerRoute) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    if (Option.isNone(url)) {
      return HttpServerResponse.text("Bad Request", { status: 400 });
    }
    // Relative assets resolve under the mount only with its trailing slash.
    if (route.rest === "" && !url.value.pathname.endsWith("/")) {
      return HttpServerResponse.redirect(`${url.value.pathname}/${url.value.search}`, {
        status: 307,
      });
    }
    const auth = yield* authenticateMediaRequest(AuthOrchestrationReadScope);
    const session = yield* liveSession(route.sid);
    // 404, not 403: a sid minted under another session or bot is not a match.
    if (
      session === null ||
      session.botHandle !== route.handle ||
      session.authSessionId !== auth.sessionId
    ) {
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    if (session.mode === "control" && !auth.scopes.includes(AuthPreviewOperateScope)) {
      return yield* failEnvironmentScopeRequired(AuthPreviewOperateScope);
    }
    // Re-validate the lock at connect time — the sweeper is the backstop.
    const bot = yield* store.get(session.botId).pipe(Effect.orElseSucceed(() => null));
    const snapshot =
      bot === null ? null : yield* computers.snapshot(bot).pipe(Effect.orElseSucceed(() => null));
    if (snapshot === null || !sessionAlive(session, snapshot)) {
      yield* kill(session.id);
      return HttpServerResponse.text("Not Found", { status: 404 });
    }
    const upstreamUrl = upstreamUrlFor(session, route.rest, url.value.searchParams);
    if (isWebSocketUpgrade(request)) {
      return yield* proxyWebSocket(request, session, upstreamUrl.replace(/^http/, "ws"));
    }
    if (request.method === "GET" || request.method === "POST" || request.method === "HEAD") {
      return yield* proxyHttp(request, session, upstreamUrl);
    }
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  });

  return BotComputerViewerProxy.of({
    mint,
    controlOwner,
    markTakeoverOwner,
    revokeForBot,
    hasActiveViewers,
    sessionCount,
    sweep,
    handle,
  });
});

export const layer: Layer.Layer<
  BotComputerViewerProxy,
  never,
  | SessionStore.SessionStore
  | BotStore.BotStore
  | BotComputerService.BotComputerService
  | HttpClient.HttpClient
> = Layer.effect(BotComputerViewerProxy, make);
