import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

/**
 * Shared bot-computer types. A bot computer is a persistent trycua/Cua Space
 * bound one-to-one to a bot; T3 owns every cua token and the bot only ever sees
 * these shapes. Values coming over HTTP or out of sqlite are untrusted until a
 * `parse*`/`is*` guard says otherwise.
 */

const TrimmedNonEmptyString = Schema.String.check(
  Schema.makeFilter((value: string) => value.trim().length > 0, {
    expected: "a non-blank string",
    toJsonSchema: () => [{ minLength: 1 }, true],
  }),
);

/** Opaque Cua Space id, `local:<name>` for local Spaces. */
export const BotComputerSpaceId = TrimmedNonEmptyString.check(Schema.isMaxLength(200)).pipe(
  Schema.brand("BotComputerSpaceId"),
);
export type BotComputerSpaceId = typeof BotComputerSpaceId.Type;
export const isBotComputerSpaceId = Schema.is(BotComputerSpaceId);

/**
 * cua `--on` create target: `local`, `auto`, `aws`, `gcp`, `modal`,
 * `host:<name>` or a registered computer name — a free string, not a closed
 * enum, since deployments register their own targets.
 */
export const BotComputerSpaceTarget = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
export type BotComputerSpaceTarget = typeof BotComputerSpaceTarget.Type;

/** The lock's own states; `error` is only a snapshot-level projection. */
export const BotComputerControlState = Schema.Literals([
  "detached",
  "ready",
  "awaiting_help",
  "human_control",
]);
export type BotComputerControlState = typeof BotComputerControlState.Type;

/** What a `BotComputerSnapshot` reports: control state plus the error overlay. */
export const BotComputerState = Schema.Literals([
  "detached",
  "ready",
  "awaiting_help",
  "human_control",
  "error",
]);
export type BotComputerState = typeof BotComputerState.Type;

export const BotComputerTakeoverKind = Schema.Literals([
  "login",
  "2fa",
  "captcha",
  "payment",
  "other",
]);
export type BotComputerTakeoverKind = typeof BotComputerTakeoverKind.Type;

export const BotComputerPowerState = Schema.Literals([
  "running",
  "stopped",
  "suspended",
  "unknown",
]);
export type BotComputerPowerState = typeof BotComputerPowerState.Type;

/** A Cua Space as list/attach surfaces show it. */
export const BotComputerSpaceSummary = Schema.Struct({
  id: BotComputerSpaceId,
  name: Schema.String,
  displayName: Schema.String,
  powerState: BotComputerPowerState,
  /** Where it runs, e.g. "local", "aws", "host:builder". */
  host: Schema.String,
  image: Schema.NullOr(Schema.String),
  /** cua kind ("container", "vm", ...); absent when the adapter cannot tell. */
  kind: Schema.optionalKey(Schema.String),
  network: Schema.optionalKey(Schema.String),
  labels: Schema.Record(Schema.String, Schema.String),
});
export type BotComputerSpaceSummary = typeof BotComputerSpaceSummary.Type;
export const isBotComputerSpaceSummary = Schema.is(BotComputerSpaceSummary);

/** A pending help request the bot filed with `bot_computer_request_takeover`. */
export const BotComputerPendingTakeover = Schema.Struct({
  requestId: Schema.String,
  kind: BotComputerTakeoverKind,
  reason: Schema.String,
  url: Schema.optionalKey(Schema.String),
  requestedAt: Schema.String,
});
export type BotComputerPendingTakeover = typeof BotComputerPendingTakeover.Type;

/** The durable binding row (bots.sqlite `bot_computers`), as the store reads it. */
export const BotComputerBinding = Schema.Struct({
  spaceId: BotComputerSpaceId,
  spaceName: Schema.String,
  hostTarget: Schema.String,
  image: Schema.NullOr(Schema.String),
  controlState: BotComputerControlState,
  pendingTakeover: Schema.NullOr(BotComputerPendingTakeover),
  updatedAt: Schema.String,
});
export type BotComputerBinding = typeof BotComputerBinding.Type;
export const isBotComputerBinding = Schema.is(BotComputerBinding);

/** PNG pixels plus the guest display size, so click coordinates make sense. */
export const BotComputerScreenshot = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  data: Schema.String,
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type BotComputerScreenshot = typeof BotComputerScreenshot.Type;

/** Everything a status surface (tool, HTTP, banner) needs — metadata only, no secrets. */
export const BotComputerSnapshot = Schema.Struct({
  botHandle: Schema.String,
  controlState: BotComputerState,
  generation: Schema.Int,
  space: Schema.NullOr(BotComputerSpaceSummary),
  pendingTakeover: Schema.NullOr(BotComputerPendingTakeover),
  viewerActive: Schema.Boolean,
  hostTarget: Schema.String,
  adapterReady: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String),
});
export type BotComputerSnapshot = typeof BotComputerSnapshot.Type;

export const BotComputerStatusView = Schema.Struct({
  botId: Schema.String,
  status: BotComputerState,
  binding: Schema.optionalKey(BotComputerBinding),
  space: Schema.optionalKey(BotComputerSpaceSummary),
});
export type BotComputerStatusView = typeof BotComputerStatusView.Type;

/** Mouse buttons cua accepts; passed through verbatim. */
export const BotComputerMouseButton = Schema.Literals(["left", "middle", "right"]);
export type BotComputerMouseButton = typeof BotComputerMouseButton.Type;

/**
 * One computer action inside a `bot_computer_act` batch. A flat struct (not a
 * union) so providers that reject `anyOf` in tool parameters still take it;
 * which fields each `type` needs is enforced server-side.
 */
export const BotComputerAction = Schema.Struct({
  type: Schema.Literals([
    "click",
    "double_click",
    "move_cursor",
    "mouse_down",
    "mouse_up",
    "type",
    "key",
    "key_down",
    "key_up",
    "hotkey",
    "scroll",
    "drag",
    "launch",
    "window_open",
    "window_focus",
  ]),
  x: Schema.optionalKey(Schema.Int),
  y: Schema.optionalKey(Schema.Int),
  button: Schema.optionalKey(BotComputerMouseButton),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10_000))),
  /** A single key name, e.g. `"enter"`, `"tab"`, `"ctrl"`. */
  key: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
  /** Chord for `hotkey`, e.g. `"ctrl+c"`, passed to cua verbatim. */
  keys: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  amount: Schema.optionalKey(Schema.Int),
  direction: Schema.optionalKey(Schema.Literals(["up", "down", "left", "right"])),
  startX: Schema.optionalKey(Schema.Int),
  startY: Schema.optionalKey(Schema.Int),
  endX: Schema.optionalKey(Schema.Int),
  endY: Schema.optionalKey(Schema.Int),
  /** App or bundle name for `launch`. */
  app: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  args: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMaxLength(1_000)))),
  /** Path or URL for `window_open`. */
  path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  windowId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
});
export type BotComputerAction = typeof BotComputerAction.Type;

export const BotComputerActionResult = Schema.Struct({
  type: Schema.String,
  ok: Schema.Boolean,
  output: Schema.optionalKey(Schema.String),
  image: Schema.optionalKey(BotComputerScreenshot),
});
export type BotComputerActionResult = typeof BotComputerActionResult.Type;

/** Actor-supplied safety/notes forwarded to cua where a tool takes them. */
export const BotComputerActSafety = Schema.Struct({
  description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type BotComputerActSafety = typeof BotComputerActSafety.Type;

export const BotComputerShellResult = Schema.Struct({
  ok: Schema.Boolean,
  output: Schema.optionalKey(Schema.String),
});
export type BotComputerShellResult = typeof BotComputerShellResult.Type;

// ─── Errors ────────────────────────────────────────────────────────────────

/** The cua CLI/daemon is missing or unreachable; degraded to "no computer". */
export class BotComputerUnavailableError extends Schema.TaggedError<BotComputerUnavailableError>()(
  "BotComputerUnavailableError",
  { reason: Schema.String },
) {}

/** A `spaces ls` matched more than one Space for a single lookup. */
export class BotComputerAmbiguousSpaceError extends Schema.TaggedError<BotComputerAmbiguousSpaceError>()(
  "BotComputerAmbiguousSpaceError",
  { spaces: Schema.Array(BotComputerSpaceSummary) },
) {}

export class BotComputerSpaceNotFoundError extends Schema.TaggedError<BotComputerSpaceNotFoundError>()(
  "BotComputerSpaceNotFoundError",
  { spaceId: Schema.String },
) {}

/** A `cua` CLI invocation exited non-zero; `stderr` is the raw cua message. */
export class BotComputerCommandError extends Schema.TaggedError<BotComputerCommandError>()(
  "BotComputerCommandError",
  {
    command: Schema.String,
    stderr: Schema.optionalKey(Schema.String),
    exitCode: Schema.optionalKey(Schema.Int),
  },
) {}

/** The pooled `cua mcp` stdio call failed or returned `isError`. */
export class BotComputerMcpError extends Schema.TaggedError<BotComputerMcpError>()(
  "BotComputerMcpError",
  { operation: Schema.String, reason: Schema.String },
) {}

/** The action/tool is not in the Phase-1 allowlist. */
export class BotComputerUnsupportedError extends Schema.TaggedError<BotComputerUnsupportedError>()(
  "BotComputerUnsupportedError",
  { tool: Schema.String, reason: Schema.optionalKey(Schema.String) },
) {}

export class BotComputerPowerError extends Schema.TaggedError<BotComputerPowerError>()(
  "BotComputerPowerError",
  { spaceId: Schema.String, operation: Schema.String, reason: Schema.String },
) {}

/** Act/observe ran while control state was not `ready`. */
export class BotComputerNotReadyError extends Schema.TaggedError<BotComputerNotReadyError>()(
  "BotComputerNotReadyError",
  { controlState: BotComputerState },
) {}

/** Generation moved mid-call; captured bytes are discarded, never delivered. */
export class BotComputerStaleGenerationError extends Schema.TaggedError<BotComputerStaleGenerationError>()(
  "BotComputerStaleGenerationError",
  { expected: Schema.Int, actual: Schema.Int },
) {}

/** The Space is bound to another bot thread (one Space serves one bot). */
export class BotComputerOwnedElsewhereError extends Schema.TaggedError<BotComputerOwnedElsewhereError>()(
  "BotComputerOwnedElsewhereError",
  { spaceId: Schema.String, ownerThreadId: Schema.String },
) {}

export class BotComputerTransferError extends Schema.TaggedError<BotComputerTransferError>()(
  "BotComputerTransferError",
  { reason: Schema.String },
) {}

/** A human tried to take over a Space T3 did not hand them, or while detached. */
export class BotComputerSpacePolicyError extends Schema.TaggedError<BotComputerSpacePolicyError>()(
  "BotComputerSpacePolicyError",
  { spaceId: Schema.String, reason: Schema.String },
) {}

export const BotComputerToolError = Schema.Union([
  BotComputerUnavailableError,
  BotComputerAmbiguousSpaceError,
  BotComputerSpaceNotFoundError,
  BotComputerCommandError,
  BotComputerMcpError,
  BotComputerUnsupportedError,
  BotComputerPowerError,
  BotComputerNotReadyError,
  BotComputerStaleGenerationError,
  BotComputerOwnedElsewhereError,
  BotComputerTransferError,
  BotComputerSpacePolicyError,
]);
export type BotComputerToolError = typeof BotComputerToolError.Type;

// ─── Tool inputs (shared by MCP tools and the later HTTP surface) ──────────

export const BotComputerSpacesInput = Schema.Struct({});
export type BotComputerSpacesInput = typeof BotComputerSpacesInput.Type;

export const BotComputerAttachInput = Schema.Struct({
  /** Handle, name, or thread id; defaults to the calling bot. */
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  /** Attach to an existing Space; absent + createIfMissing makes a new one. */
  spaceId: Schema.optionalKey(BotComputerSpaceId),
  /** Create a Space when `spaceId` is absent. Default true. */
  createIfMissing: Schema.optionalKey(Schema.Boolean),
  displayName: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  image: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  network: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /** cua `--on` target; default resolved server-side. */
  target: Schema.optionalKey(BotComputerSpaceTarget),
});
export type BotComputerAttachInput = typeof BotComputerAttachInput.Type;

export const BotComputerCreateInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  displayName: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  image: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  network: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  target: Schema.optionalKey(BotComputerSpaceTarget),
});
export type BotComputerCreateInput = typeof BotComputerCreateInput.Type;

export const BotComputerStatusInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
});
export type BotComputerStatusInput = typeof BotComputerStatusInput.Type;

export const BotComputerScreenshotInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
});
export type BotComputerScreenshotInput = typeof BotComputerScreenshotInput.Type;

export const BotComputerActInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  actions: Schema.Array(BotComputerAction).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  safety: Schema.optionalKey(BotComputerActSafety),
});
export type BotComputerActInput = typeof BotComputerActInput.Type;

export const BotComputerShellInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)),
  timeoutSeconds: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 90 })),
  ),
});
export type BotComputerShellInput = typeof BotComputerShellInput.Type;

export const BotComputerRequestTakeoverInput = Schema.Struct({
  bot: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  kind: BotComputerTakeoverKind,
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  /** Where the human should go to help (e.g. the sign-in page on screen). */
  url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type BotComputerRequestTakeoverInput = typeof BotComputerRequestTakeoverInput.Type;

// ─── HTTP control-plane inputs (/api/bots/:handle/computer/*) ────────────────

export const BotComputerPowerInput = Schema.Struct({
  action: Schema.Literals(["start", "stop"]),
});
export type BotComputerPowerInput = typeof BotComputerPowerInput.Type;

export const BotComputerResetInput = Schema.Struct({
  confirm: Schema.Boolean,
});
export type BotComputerResetInput = typeof BotComputerResetInput.Type;

export const BotComputerTakeoverInput = Schema.Struct({
  threadId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
});
export type BotComputerTakeoverInput = typeof BotComputerTakeoverInput.Type;

export const BotComputerHandbackInput = Schema.Struct({
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type BotComputerHandbackInput = typeof BotComputerHandbackInput.Type;

export const BotComputerCancelTakeoverInput = Schema.Struct({
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type BotComputerCancelTakeoverInput = typeof BotComputerCancelTakeoverInput.Type;

export const BotComputerViewerMode = Schema.Literals(["watch", "control"]);
export type BotComputerViewerMode = typeof BotComputerViewerMode.Type;

export const BotComputerViewerTicketInput = Schema.Struct({
  /** "watch" (default) mints a view-only upstream ticket; "control" needs the takeover lock. */
  mode: Schema.optionalKey(BotComputerViewerMode),
});
export type BotComputerViewerTicketInput = typeof BotComputerViewerTicketInput.Type;

/**
 * What a minted viewer session hands the client. `url` + `hash` build the
 * iframe/WebView src (`url#hash`); the cua ticket never appears in either.
 */
export const BotComputerViewerTicket = Schema.Struct({
  viewerSessionId: Schema.String,
  /** Same-origin proxy path, e.g. `/api/bots/<handle>/computer/viewer/s/<sid>/`. */
  url: Schema.String,
  /** Fragment for the viewer page; carries the sid as the ticket placeholder. */
  hash: Schema.String,
  mode: BotComputerViewerMode,
  expiresAtUnix: Schema.Int,
});
export type BotComputerViewerTicket = typeof BotComputerViewerTicket.Type;

/** The compact computer status embedded in bot cards — cheap reads only. */
export const BotComputerSummary = Schema.Struct({
  controlState: BotComputerControlState,
  spaceId: Schema.NullOr(BotComputerSpaceId),
  spaceName: Schema.optionalKey(Schema.String),
  pendingTakeover: Schema.Boolean,
  viewerActive: Schema.Boolean,
});
export type BotComputerSummary = typeof BotComputerSummary.Type;

// ─── HTTP/body parsing (settings.ts conventions: explicit errors, no throw) ─

export type BotComputerParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

const parseWith = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: unknown,
): BotComputerParseResult<S["Type"]> => {
  const exit = Schema.decodeUnknownExit(schema)(input);
  if (exit._tag === "Success") return { ok: true, value: exit.value };
  const error = Cause.squash(exit.cause);
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
};

export const parseBotComputerAttachInput = (input: unknown) =>
  parseWith(BotComputerAttachInput, input);
export const parseBotComputerCreateInput = (input: unknown) =>
  parseWith(BotComputerCreateInput, input);
export const parseBotComputerAction = (input: unknown) => parseWith(BotComputerAction, input);
export const parseBotComputerPowerInput = (input: unknown) =>
  parseWith(BotComputerPowerInput, input);
export const parseBotComputerResetInput = (input: unknown) =>
  parseWith(BotComputerResetInput, input);
export const parseBotComputerTakeoverInput = (input: unknown) =>
  parseWith(BotComputerTakeoverInput, input);
export const parseBotComputerHandbackInput = (input: unknown) =>
  parseWith(BotComputerHandbackInput, input);
export const parseBotComputerCancelTakeoverInput = (input: unknown) =>
  parseWith(BotComputerCancelTakeoverInput, input);
export const parseBotComputerViewerTicketInput = (input: unknown) =>
  parseWith(BotComputerViewerTicketInput, input);

/** Labels T3 stamps on every Space it creates; `listSpaces` filters on them. */
export const BOT_COMPUTER_MANAGED_LABEL = "t3.managed";
export const BOT_COMPUTER_BOT_ID_LABEL = "t3.bot_id";
export const BOT_COMPUTER_BOT_HANDLE_LABEL = "t3.bot_handle";
export const BOT_COMPUTER_BOT_NAME_LABEL = "t3.bot_name";
