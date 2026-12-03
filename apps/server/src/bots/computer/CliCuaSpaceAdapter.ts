// The real adapter: one-shot `cua <args> --json` for lifecycle, and one pooled
// `cua mcp --permissions computer:all` NDJSON-stdio child for computer calls.
// Every computer call passes an explicit `sandbox`; `cua do` is never used and
// `computer_clipboard_get` is never called (SPIKE.md §2).
import {
  BotComputerCommandError,
  BotComputerMcpError,
  BotComputerUnavailableError,
  BotComputerUnsupportedError,
  type BotComputerAction,
  type BotComputerActionResult,
  type BotComputerScreenshot,
  type BotComputerSpaceSummary,
} from "@t3tools/bots/computer";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";

const CUA_BIN = process.env.T3_CUA_BIN ?? "cua";
const FORCE_KILL_AFTER = "2 seconds" as const;
const DEFAULT_COMMAND_TIMEOUT_SECONDS = 60;
const CREATE_TIMEOUT_SECONDS = 300;
const MCP_CALL_TIMEOUT_SECONDS = 90;

type SpawnService = ChildProcessSpawner.ChildProcessSpawner;

const mcpError = (operation: string, reason: string) =>
  new BotComputerMcpError({ operation, reason });
const commandError = (
  command: string,
  stderr?: string,
  exitCode?: number,
): BotComputerCommandError =>
  new BotComputerCommandError({
    command,
    ...(stderr === undefined ? {} : { stderr }),
    ...(exitCode === undefined ? {} : { exitCode }),
  });

const JsonValue = Schema.fromJsonString(Schema.Unknown);

const JsonRpcFrame = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Unknown),
  }),
);

const decodeJson = Schema.decodeExit(JsonValue);
const decodeJsonRpcFrame = Schema.decodeExit(JsonRpcFrame);
const isMcpError = Schema.is(BotComputerMcpError);

const encodeJsonValue = Schema.encodeEffect(JsonValue);

const encodeLine = (frame: unknown, operation: string) =>
  encodeJsonValue(frame).pipe(
    Effect.map((json) => new TextEncoder().encode(`${json}\n`)),
    Effect.mapError(() => mcpError(operation, "could not encode request frame")),
  );

interface CuaRunOut {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** One-shot `cua` invocation: spawn → collect stdout/stderr/exit → done. */
const runCua: (
  args: ReadonlyArray<string>,
  options?: { readonly timeoutSeconds?: number },
) => Effect.Effect<CuaRunOut, BotComputerUnavailableError | BotComputerMcpError, SpawnService> =
  Effect.fn("CliCuaSpaceAdapter.runCua")(function* (
    args: ReadonlyArray<string>,
    options?: { readonly timeoutSeconds?: number },
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const resolved = yield* resolveSpawnCommand(CUA_BIN, args, {});
    const run = Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make(resolved.command, resolved.args, {
            shell: resolved.shell,
            stdin: "ignore",
            forceKillAfter: FORCE_KILL_AFTER,
          }),
        )
        .pipe(Effect.mapError((cause) => mcpError("spawn", String(cause))));
      yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 8 * 1024 * 1024 }),
          collectUint8StreamText({ stream: child.stderr, maxBytes: 512 * 1024 }),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError((cause) => mcpError("collect", String(cause))));
      return { stdout: stdout.text, stderr: stderr.text, exitCode: Number(exitCode) };
    });
    return yield* run.pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: `${options?.timeoutSeconds ?? DEFAULT_COMMAND_TIMEOUT_SECONDS} seconds`,
        orElse: () => Effect.fail(mcpError("cli", `cua timed out running: cua ${args.join(" ")}`)),
      }),
      Effect.mapError((error) =>
        isMcpError(error) && /no such file|enoent|command not found|not found/i.test(error.reason)
          ? new BotComputerUnavailableError({ reason: `cua CLI not found: ${error.reason}` })
          : error,
      ),
    );
  });

/** Run `cua ... --json`, fail non-zero exits with stderr verbatim. */
const runCuaJson: (
  args: ReadonlyArray<string>,
  options?: { readonly timeoutSeconds?: number },
) => Effect.Effect<
  unknown,
  BotComputerUnavailableError | BotComputerMcpError | BotComputerCommandError,
  SpawnService
> = Effect.fn("CliCuaSpaceAdapter.runCuaJson")(function* (
  args: ReadonlyArray<string>,
  options?: { readonly timeoutSeconds?: number },
) {
  const argv = [...args, "--json"];
  const out = yield* runCua(argv, options);
  if (out.exitCode !== 0) {
    return yield* commandError(
      `cua ${argv.join(" ")}`,
      out.stderr.trim() || undefined,
      out.exitCode,
    );
  }
  const decoded = decodeJson(out.stdout);
  if (decoded._tag === "Failure") {
    return yield* commandError(
      `cua ${argv.join(" ")}`,
      `unexpected non-JSON output: ${out.stdout.slice(0, 300)}`,
    );
  }
  return decoded.value;
});

// ─── Pooled `cua mcp` stdio client ─────────────────────────────────────────

interface McpContentBlock {
  readonly type?: string;
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
}

/** The decoded `tools/call` result. */
export interface CuaToolResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly image?: { readonly data: string; readonly mimeType: string };
}

interface PendingRequest {
  readonly deferred: Deferred.Deferred<unknown, BotComputerMcpError>;
  readonly operation: string;
}

interface PooledMcp {
  readonly write: (frame: unknown) => Effect.Effect<void, BotComputerMcpError>;
  readonly request: (
    method: string,
    params: Record<string, unknown>,
    operation: string,
  ) => Effect.Effect<unknown, BotComputerMcpError>;
}

/** The pooled entry: `child` is the identity CAS eviction compares on. */
interface PooledSlot {
  readonly mcp: PooledMcp;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
}

/** `tools/call` resolves `frame.result`, so `raw` is the MCP result object itself. */
const parseCuaToolResult = (raw: unknown): CuaToolResult => {
  const result = raw as
    | {
        readonly content?: ReadonlyArray<McpContentBlock>;
        readonly isError?: boolean;
        readonly structuredContent?: unknown;
      }
    | undefined;
  const content = result?.content ?? [];
  const imageBlock = content.find(
    (block) => block.type === "image" && typeof block.data === "string",
  );
  const text = content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n");
  const structured =
    result?.structuredContent !== undefined ? JSON.stringify(result.structuredContent) : undefined;
  return {
    ok: result?.isError !== true,
    ...(text === "" && structured === undefined
      ? {}
      : { text: text === "" ? (structured ?? "") : text }),
    ...(imageBlock === undefined
      ? {}
      : {
          image: { data: imageBlock.data as string, mimeType: imageBlock.mimeType ?? "image/png" },
        }),
  };
};

const frameErrorMessage = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof (error as { message?: unknown }).message === "string"
    ? (error as { message: string }).message
    : "request failed";

const makeMcpPool = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const current = yield* Ref.make<Option.Option<PooledSlot>>(Option.none());
  const spawnLock = yield* Semaphore.make(1);
  let nextId = 0;

  const spawn = Effect.gen(function* () {
    const resolved = yield* resolveSpawnCommand(
      CUA_BIN,
      ["mcp", "--permissions", "computer:all"],
      {},
    );
    // stdin is one long-lived stream fed from a queue: `Stream.run(child.stdin)`
    // closes the pipe after a single write, which would end the MCP server after
    // the handshake frame. Frames go in as single offers; eviction shuts the
    // queue down, ending the stream so the child sees EOF.
    const stdinQueue = yield* Queue.unbounded<Uint8Array>();
    const child = yield* spawner
      .spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          shell: resolved.shell,
          stdin: { stream: Stream.fromQueue(stdinQueue) },
          forceKillAfter: FORCE_KILL_AFTER,
        }),
      )
      .pipe(
        Effect.provideService(Scope.Scope, serviceScope),
        Effect.mapError(
          (cause) =>
            new BotComputerUnavailableError({ reason: `could not start cua mcp: ${cause}` }),
        ),
      );

    const pending = new Map<number, PendingRequest>();
    const writeMutex = yield* Semaphore.make(1);

    /**
     * Drop this child from the pool and kill it. A write timeout or a protocol
     * error means the child is wedged or dead; keeping it would stall every
     * later call and leak the `cua mcp` process. The slot clear is compare-
     * and-set on this child, so a replacement that already took over stays.
     */
    const evictSelf = Ref.get(current).pipe(
      Effect.flatMap((slot) =>
        Option.isSome(slot) && slot.value.child === child
          ? Ref.set(current, Option.none())
          : Effect.void,
      ),
      Effect.andThen(Queue.shutdown(stdinQueue).pipe(Effect.ignore)),
      Effect.andThen(child.kill().pipe(Effect.ignore)),
    );

    const failAll = (reason: string) =>
      Effect.sync(() => {
        const drained = [...pending.values()];
        pending.clear();
        return drained;
      }).pipe(
        Effect.flatMap((drained) =>
          Effect.forEach(
            drained,
            (request) => Deferred.fail(request.deferred, mcpError(request.operation, reason)),
            { discard: true },
          ),
        ),
      );

    const routeLine = Effect.fn("CliCuaSpaceAdapter.routeLine")(function* (line: string) {
      const trimmed = line.trim();
      if (trimmed === "") return;
      const decoded = decodeJsonRpcFrame(trimmed);
      if (decoded._tag === "Failure") {
        // cua progress chatter is not JSON-RPC; ignore it.
        return;
      }
      const frame = decoded.value;
      const id = frame.id;
      if (typeof id !== "number") return;
      const request = pending.get(id);
      if (request === undefined) return;
      pending.delete(id);
      if (frame.error !== undefined) {
        yield* Deferred.fail(
          request.deferred,
          mcpError(request.operation, frameErrorMessage(frame.error)),
        );
      } else {
        yield* Deferred.succeed(request.deferred, frame.result);
      }
    });

    // When stdout closes the child is gone: release the slot so the next call
    // respawns, and fail anything still in flight. The clear is compare-and-set
    // on this child so an exit landing after a respawn can't wipe the new one.
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(routeLine),
      Effect.ensuring(
        Ref.get(current).pipe(
          Effect.flatMap((slot) =>
            Option.isSome(slot) && slot.value.child === child
              ? Ref.set(current, Option.none())
              : Effect.void,
          ),
          Effect.andThen(failAll("cua mcp exited")),
        ),
      ),
      Effect.catchCause((cause) => Effect.logDebug("cua mcp pump ended", { cause })),
      Effect.forkIn(serviceScope),
    );

    const request: (
      method: string,
      params: Record<string, unknown>,
      operation: string,
    ) => Effect.Effect<unknown, BotComputerMcpError> = Effect.fn("CliCuaSpaceAdapter.mcpRequest")(
      function* (method, params, operation) {
        const id = ++nextId;
        const line = yield* encodeLine({ jsonrpc: "2.0", id, method, params }, operation);
        const deferred = yield* Deferred.make<unknown, BotComputerMcpError>();
        pending.set(id, { deferred, operation });
        return yield* writeMutex
          .withPermits(1)(
            Queue.offer(stdinQueue, line).pipe(
              Effect.flatMap((offered) =>
                offered ? Effect.void : Effect.fail(mcpError(operation, "cua mcp stdin is closed")),
              ),
              Effect.mapError((cause) =>
                isMcpError(cause) ? cause : mcpError(operation, `stdin write failed: ${cause}`),
              ),
            ),
          )
          .pipe(
            // The timeout wraps the write too: a child that stopped reading
            // stdin would otherwise hold writeMutex and deadlock the pool.
            Effect.andThen(Deferred.await(deferred)),
            Effect.timeoutOrElse({
              duration: `${MCP_CALL_TIMEOUT_SECONDS} seconds`,
              orElse: () => Effect.fail(mcpError(operation, `cua mcp ${method} timed out`)),
            }),
            Effect.tapError(() => evictSelf),
            Effect.ensuring(Effect.sync(() => void pending.delete(id))),
          );
      },
    );

    const write: (frame: unknown) => Effect.Effect<void, BotComputerMcpError> = (frame) =>
      Effect.flatMap(encodeLine(frame, "notify"), (line) =>
        writeMutex
          .withPermits(1)(
            Queue.offer(stdinQueue, line).pipe(
              Effect.flatMap((offered) =>
                offered ? Effect.void : Effect.fail(mcpError("notify", "cua mcp stdin is closed")),
              ),
              Effect.mapError((cause) =>
                isMcpError(cause) ? cause : mcpError("notify", `stdin write failed: ${cause}`),
              ),
            ),
          )
          .pipe(
            Effect.timeoutOrElse({
              duration: `${MCP_CALL_TIMEOUT_SECONDS} seconds`,
              orElse: () => Effect.fail(mcpError("notify", "cua mcp stdin write timed out")),
            }),
            Effect.tapError(() => evictSelf),
          ),
      );

    const pooled: PooledMcp = { write, request };

    // MCP handshake; cua answers tools/list without it, but strict hosts need it.
    yield* request(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "t3-code", version: "0" },
      },
      "initialize",
    ).pipe(Effect.tapError(() => evictSelf));
    yield* write({ jsonrpc: "2.0", method: "notifications/initialized" }).pipe(Effect.ignore);

    yield* Ref.set(current, Option.some({ mcp: pooled, child }));
    return pooled;
  });

  // Re-check inside the lock: a second caller arriving mid-spawn must not
  // start a duplicate child.
  const pooled: Effect.Effect<PooledMcp, BotComputerUnavailableError | BotComputerMcpError> =
    Effect.flatMap(
      Ref.get(current),
      Option.match({
        onNone: () =>
          spawnLock.withPermits(1)(
            Effect.flatMap(
              Ref.get(current),
              Option.match({
                onNone: () => spawn,
                onSome: (slot) => Effect.succeed(slot.mcp),
              }),
            ),
          ),
        onSome: (slot) => Effect.succeed(slot.mcp),
      }),
    );

  const call: (
    tool: string,
    args: Record<string, unknown>,
    operation: string,
  ) => Effect.Effect<CuaToolResult, BotComputerUnavailableError | BotComputerMcpError> = Effect.fn(
    "CliCuaSpaceAdapter.mcpCall",
  )(function* (tool, args, operation) {
    // Request failures evict and kill their own child inside `request`.
    const mcp = yield* pooled;
    const raw = yield* mcp.request("tools/call", { name: tool, arguments: args }, operation);
    return parseCuaToolResult(raw);
  });

  return { call } as const;
});

// ─── spaces ls/create/start/stop/delete/set ─────────────────────────────────

const normalizePowerState = (value: unknown): BotComputerSpaceSummary["powerState"] =>
  value === "running" || value === "stopped" || value === "suspended" ? value : "unknown";

const spaceSummary = (entry: Record<string, unknown>): BotComputerSpaceSummary => {
  const id = String(entry.id ?? entry.name ?? "");
  const resources = (entry.resources ?? {}) as { powerState?: unknown };
  const network = (entry.network ?? {}) as { settings?: { preset?: unknown } };
  return {
    id: id as BotComputerSpaceSummary["id"],
    name: String(entry.name ?? id),
    displayName: String(entry.display_name ?? entry.name ?? id),
    powerState: normalizePowerState(entry.power_state ?? resources.powerState),
    host: String(entry.provider ?? id.split(":")[0] ?? "local"),
    image: typeof entry.image === "string" ? entry.image : null,
    ...(entry.kind === undefined ? {} : { kind: String(entry.kind) }),
    ...(network.settings?.preset === undefined ? {} : { network: String(network.settings.preset) }),
    labels:
      typeof entry.labels === "object" && entry.labels !== null
        ? (entry.labels as Record<string, string>)
        : {},
  };
};

const listSpacesRaw: (input?: {
  readonly labels?: Readonly<Record<string, string>>;
}) => Effect.Effect<
  ReadonlyArray<BotComputerSpaceSummary>,
  BotComputerUnavailableError | BotComputerMcpError | BotComputerCommandError,
  SpawnService
> = Effect.fn("CliCuaSpaceAdapter.listSpaces")(function* (input?: {
  readonly labels?: Readonly<Record<string, string>>;
}) {
  const labelArgs = Object.entries(input?.labels ?? {}).flatMap(([key, value]) => [
    "--label",
    `${key}=${value}`,
  ]);
  const out = yield* runCuaJson(["spaces", "ls", "--no-size", ...labelArgs]);
  const spaces = (out as { spaces?: ReadonlyArray<Record<string, unknown>> }).spaces ?? [];
  return spaces.map(spaceSummary);
});

// ─── The Phase-1 computer tool allowlist ────────────────────────────────────

/** Which `computer_*` tool each action type calls and the args it sends. */
const actionToolArgs = (
  action: BotComputerAction,
): { readonly tool: string; readonly args: Record<string, unknown> } | string => {
  const xy =
    action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : undefined;
  switch (action.type) {
    case "click":
      return xy === undefined
        ? "click needs x and y"
        : {
            tool: "computer_click",
            args: { ...xy, ...(action.button ? { button: action.button } : {}) },
          };
    case "double_click":
      return xy === undefined
        ? "double_click needs x and y"
        : { tool: "computer_double_click", args: xy };
    case "move_cursor":
      return xy === undefined
        ? "move_cursor needs x and y"
        : { tool: "computer_move_cursor", args: xy };
    case "mouse_down":
      return xy === undefined
        ? "mouse_down needs x and y"
        : {
            tool: "computer_mouse_down",
            args: { ...xy, ...(action.button ? { button: action.button } : {}) },
          };
    case "mouse_up":
      return xy === undefined
        ? "mouse_up needs x and y"
        : {
            tool: "computer_mouse_up",
            args: { ...xy, ...(action.button ? { button: action.button } : {}) },
          };
    case "type":
      return action.text === undefined
        ? "type needs text"
        : { tool: "computer_type", args: { text: action.text } };
    case "key":
      return action.key === undefined
        ? "key needs key"
        : { tool: "computer_key", args: { key: action.key } };
    case "key_down":
      return action.key === undefined
        ? "key_down needs key"
        : { tool: "computer_key_down", args: { key: action.key } };
    case "key_up":
      return action.key === undefined
        ? "key_up needs key"
        : { tool: "computer_key_up", args: { key: action.key } };
    case "hotkey":
      return action.keys === undefined
        ? 'hotkey needs keys (e.g. "ctrl+c")'
        : { tool: "computer_hotkey", args: { keys: action.keys } };
    case "scroll":
      return {
        tool: "computer_scroll",
        args: {
          ...(action.direction ? { direction: action.direction } : {}),
          ...(action.amount === undefined ? {} : { amount: action.amount }),
        },
      };
    case "drag":
      return action.startX === undefined ||
        action.startY === undefined ||
        action.endX === undefined ||
        action.endY === undefined
        ? "drag needs startX, startY, endX and endY"
        : {
            tool: "computer_drag",
            args: {
              start_x: action.startX,
              start_y: action.startY,
              end_x: action.endX,
              end_y: action.endY,
            },
          };
    case "launch":
      return action.app === undefined
        ? "launch needs app"
        : {
            tool: "computer_launch",
            args: { app: action.app, ...(action.args === undefined ? {} : { args: action.args }) },
          };
    case "window_open":
      return action.path === undefined
        ? "window_open needs path"
        : { tool: "computer_window_open", args: { path: action.path } };
    case "window_focus":
      return action.windowId === undefined
        ? "window_focus needs windowId"
        : { tool: "computer_window_focus", args: { window_id: action.windowId } };
    default:
      return `unsupported action ${(action as { type: string }).type}`;
  }
};

// ─── Service ────────────────────────────────────────────────────────────────

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mcp = yield* makeMcpPool;

  /** Methods expose `R = never`; the spawner was captured at build. */
  const provideSpawner = <A, E>(
    effect: Effect.Effect<A, E, SpawnService>,
  ): Effect.Effect<A, E, never> =>
    Effect.provideService(effect, ChildProcessSpawner.ChildProcessSpawner, spawner);

  const isAvailable = Effect.suspend(() =>
    provideSpawner(runCua(["spaces", "ls", "--no-size"], { timeoutSeconds: 15 })).pipe(
      Effect.map(
        (out) =>
          ({
            ok: out.exitCode === 0,
            ...(out.exitCode === 0 ? {} : { reason: out.stderr.trim() }),
          }) as const,
      ),
      Effect.orElseSucceed((error) => ({ ok: false, reason: error.message }) as const),
    ),
  );

  const listSpaces = (input?: { readonly labels?: Readonly<Record<string, string>> }) =>
    provideSpawner(listSpacesRaw(input));

  const createSpace: (
    input: CuaSpaceAdapter.CuaCreateSpaceInput,
  ) => Effect.Effect<
    BotComputerSpaceSummary,
    BotComputerUnavailableError | BotComputerMcpError | BotComputerCommandError
  > = Effect.fn("CliCuaSpaceAdapter.createSpace")(function* (input) {
    const labelArgs = Object.entries(input.labels).flatMap(([key, value]) => [
      "--label",
      `${key}=${value}`,
    ]);
    const out = yield* provideSpawner(
      runCuaJson(
        [
          "spaces",
          "create",
          input.image,
          "--on",
          input.target,
          "--name",
          input.name,
          "--network",
          input.network,
          ...labelArgs,
        ],
        { timeoutSeconds: CREATE_TIMEOUT_SECONDS },
      ),
    );
    const first = (out as { spaces?: ReadonlyArray<Record<string, unknown>> }).spaces?.[0];
    if (first === undefined) {
      return yield* commandError("cua spaces create", "create returned no space record");
    }
    return spaceSummary(first);
  });

  const simpleJsonCommand = (argv: ReadonlyArray<string>) =>
    provideSpawner(runCuaJson(argv)).pipe(Effect.asVoid);

  const startSpace = (spaceId: string) => simpleJsonCommand(["spaces", "start", spaceId]);

  const stopSpace: (
    spaceId: string,
  ) => Effect.Effect<
    void,
    BotComputerUnavailableError | BotComputerMcpError | BotComputerCommandError
  > = Effect.fn("CliCuaSpaceAdapter.stopSpace")(function* (spaceId) {
    // gVisor containers lose their filesystem on `stop`; suspend keeps it (SPIKE §3).
    const spaces = yield* provideSpawner(listSpacesRaw());
    const kind = spaces.find((space) => space.id === spaceId)?.kind;
    const verb = kind === "container" ? "suspend" : "stop";
    return yield* provideSpawner(runCuaJson(["spaces", verb, spaceId])).pipe(Effect.asVoid);
  });

  const deleteSpace = (spaceId: string) =>
    simpleJsonCommand(["spaces", "delete", spaceId, "--force"]);

  const setClipboardPolicy = (spaceId: string, mode: "viewing" | "ask" | "off") =>
    simpleJsonCommand(["spaces", "set", spaceId, "--clipboard", mode]);

  const computerCall = (tool: string, spaceId: string, args: Record<string, unknown>) =>
    mcp.call(tool, { sandbox: spaceId, ...args }, tool);

  const clearGuestClipboard = (spaceId: string) =>
    computerCall("computer_clipboard_set", spaceId, { text: "" }).pipe(
      Effect.map((result) => ({ cleared: result.ok })),
      Effect.orElseSucceed(() => ({ cleared: false })),
    );

  const getViewerUpstream: (input: {
    readonly spaceId: string;
    readonly viewOnly: boolean;
    readonly ttlSeconds: number;
  }) => Effect.Effect<
    CuaSpaceAdapter.CuaViewerUpstream,
    BotComputerUnavailableError | BotComputerMcpError | BotComputerCommandError
  > = Effect.fn("CliCuaSpaceAdapter.getViewerUpstream")(function* (input) {
    const out = yield* provideSpawner(
      runCuaJson(
        [
          "sb",
          "view",
          input.spaceId,
          "--no-open",
          "--ttl",
          `${input.ttlSeconds}s`,
          ...(input.viewOnly ? ["--view-only"] : []),
        ],
        { timeoutSeconds: 30 },
      ),
    );
    const url = (out as { url?: unknown }).url;
    const expires = (out as { expires_at_unix?: unknown }).expires_at_unix;
    if (typeof url !== "string" || typeof expires !== "number") {
      return yield* commandError("cua sb view", "missing url/expires_at_unix in sb view output");
    }
    return { url, expiresAtUnix: expires };
  });

  const screenshot: (
    spaceId: string,
  ) => Effect.Effect<BotComputerScreenshot, BotComputerUnavailableError | BotComputerMcpError> =
    Effect.fn("CliCuaSpaceAdapter.screenshot")(function* (spaceId) {
      const shot = yield* computerCall("computer_screenshot", spaceId, {});
      if (!shot.ok || shot.image === undefined) {
        return yield* mcpError(
          "computer_screenshot",
          shot.text ?? (shot.ok ? "no image in result" : "screenshot failed"),
        );
      }
      const size = yield* computerCall("computer_get_screen_size", spaceId, {}).pipe(
        Effect.orElseSucceed(() => ({ ok: false }) as const),
      );
      const dims =
        size.ok === true && typeof size.text === "string"
          ? (() => {
              const decoded = decodeJson(size.text);
              if (decoded._tag !== "Success") return { width: 0, height: 0 };
              const parsed = decoded.value as {
                size?: { width?: number; height?: number };
              };
              return {
                width: parsed.size?.width ?? 0,
                height: parsed.size?.height ?? 0,
              };
            })()
          : { width: 0, height: 0 };
      const result: BotComputerScreenshot = {
        mimeType: "image/png",
        data: shot.image.data,
        width: dims.width > 0 ? dims.width : 1280,
        height: dims.height > 0 ? dims.height : 800,
      };
      return result;
    });

  const act: (
    spaceId: string,
    action: BotComputerAction,
    _safety?: { readonly description?: string },
  ) => Effect.Effect<
    BotComputerActionResult,
    BotComputerUnavailableError | BotComputerMcpError | BotComputerUnsupportedError
  > = Effect.fn("CliCuaSpaceAdapter.act")(function* (spaceId, action, _safety) {
    const mapped = actionToolArgs(action);
    if (typeof mapped === "string") {
      return yield* new BotComputerUnsupportedError({ tool: action.type, reason: mapped });
    }
    const result = yield* computerCall(mapped.tool, spaceId, mapped.args);
    const out: BotComputerActionResult = {
      type: action.type,
      ok: result.ok,
      ...(result.text === undefined ? {} : { output: result.text }),
    };
    return out;
  });

  const shell: (
    spaceId: string,
    command: string,
    timeoutSeconds?: number,
  ) => Effect.Effect<
    { readonly ok: boolean; readonly output?: string },
    BotComputerUnavailableError | BotComputerMcpError
  > = Effect.fn("CliCuaSpaceAdapter.shell")(function* (spaceId, command, timeoutSeconds) {
    const result = yield* computerCall("computer_shell", spaceId, { command }).pipe(
      Effect.timeoutOrElse({
        duration: `${timeoutSeconds ?? MCP_CALL_TIMEOUT_SECONDS} seconds`,
        orElse: () => Effect.fail(mcpError("computer_shell", `shell timed out`)),
      }),
    );
    return {
      ok: result.ok,
      ...(result.text === undefined ? {} : { output: result.text }),
    };
  });

  return CuaSpaceAdapter.CuaSpaceAdapter.of({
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
});

export const layer: Layer.Layer<CuaSpaceAdapter.CuaSpaceAdapter, never, SpawnService> =
  Layer.effect(CuaSpaceAdapter.CuaSpaceAdapter, make);
