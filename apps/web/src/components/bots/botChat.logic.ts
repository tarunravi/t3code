import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import * as DateTime from "effect/DateTime";
import {
  PROVIDER_DISPLAY_NAMES,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";

/** Whether a step is still going, finished, or ended badly. */
export type BotChatStepState = "running" | "done" | "failed";

/** One tool call, as a single "✓ Tool → short result" line with optional detail. */
export interface BotChatTool {
  readonly id: string;
  /** Built-in tools are named by kind, so the view can translate them; others carry `name`. */
  readonly kind: "shell" | "edit" | "search" | "web" | "tool";
  readonly name: string | null;
  /** The short result. With `count`, it is what was looked for and `count` is what came back. */
  readonly result: string;
  readonly count: number | null;
  readonly detail: string | null;
  readonly state: BotChatStepState;
}

/** Work a helper (subagent) did for the bot. */
export interface BotChatHelper {
  readonly id: string;
  /** Null when neither a title nor a provider names it; the view says "Helper". */
  readonly name: string | null;
  readonly text: string | null;
  readonly state: BotChatStepState;
}

/** One `message_bot` call: what this bot sent another bot, and the reply it got. */
export interface BotExchange {
  readonly id: string;
  /** The bot as the caller named it, and as the server resolved it once it answered. */
  readonly target: string;
  readonly targetId: string | null;
  readonly targetHandle: string | null;
  readonly targetName: string | null;
  readonly message: string;
  readonly reply: string | null;
  /** Why there is no reply: a timeout, a refusal or a failed turn. */
  readonly note: string | null;
  readonly state: BotChatStepState;
}

export type BotChatEntry =
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  /** A message another thread's agent sent; the view credits it when that thread is a bot's. */
  | {
      readonly kind: "inbound";
      readonly id: string;
      readonly text: string;
      readonly senderThreadId: string;
    }
  | { readonly kind: "messaged"; readonly id: string; readonly exchange: BotExchange }
  | {
      readonly kind: "bot";
      readonly id: string;
      readonly itemId: string;
      readonly text: string;
      readonly streaming: boolean;
    }
  | {
      readonly kind: "tools";
      readonly id: string;
      readonly tools: readonly BotChatTool[];
      /** When the first step started and the last one finished, in epoch ms; null if unknown. */
      readonly startedAtMs: number | null;
      readonly endedAtMs: number | null;
    }
  | { readonly kind: "helpers"; readonly id: string; readonly helpers: readonly BotChatHelper[] }
  | {
      readonly kind: "notice";
      readonly id: string;
      readonly text: string;
      readonly tone: "info" | "error";
    };

/** A one-line result is cut here; the detail keeps the whole thing. */
const RESULT_CHARS = 72;

function oneLine(text: string, max = RESULT_CHARS): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function lastLine(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.at(-1) ?? "";
}

function stepState(item: OrchestrationV2TurnItem): BotChatStepState {
  switch (item.status) {
    case "failed":
    case "cancelled":
    case "interrupted":
      return "failed";
    case "completed":
    case "idle":
      return "done";
    default:
      return "running";
  }
}

function stringify(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** The text parts of MCP or ACP tool content: `{ text }` or `{ content: { text } }`. */
function contentText(parts: readonly unknown[]): string {
  return parts
    .flatMap((part: unknown) => {
      if (typeof part !== "object" || part === null) return [];
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") return [text];
      const inner = (part as { content?: { text?: unknown } }).content?.text;
      return typeof inner === "string" ? [inner] : [];
    })
    .join("\n");
}

/** Text a tool returned, from MCP's `{ content: [{ type: "text", text }] }`, ACP content or a plain value. */
function toolOutputText(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const text = contentText(output);
    if (text !== "") return text;
  }
  if (typeof output === "object" && output !== null && "content" in output) {
    const content = (output as { readonly content: unknown }).content;
    if (Array.isArray(content)) {
      const text = contentText(content);
      if (text !== "") return text;
    }
  }
  return stringify(output);
}

/** `mcp__server__tool` reads as `server tool`; other names stay as they are. */
function toolDisplayName(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/u.exec(name);
  if (mcp === null) return name;
  return `${mcp[1]!.replace(/[-_]+/gu, " ")} ${mcp[2]!.replace(/_+/gu, " ")}`;
}

/** The last part of a path, so a tool line names `module0.ts` rather than the whole path. */
function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/u, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

const INPUT_SUMMARY_KEYS = ["file_path", "filePath", "path", "command", "pattern", "query", "url"];

/** What a tool was pointed at, from its input: a file name, a command or a query. */
function inputSummary(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  for (const key of INPUT_SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    return key.toLowerCase().includes("path") ? baseName(value) : oneLine(value, 48);
  }
  return null;
}

function toolNameOf(item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>) {
  const name = item.toolName ?? item.title;
  return name === null || name.trim() === "" ? null : toolDisplayName(name);
}

/** The tool line for an item, or null when the item is not tool activity. */
function botChatTool(item: OrchestrationV2TurnItem): BotChatTool | null {
  const state = stepState(item);
  switch (item.type) {
    case "command_execution": {
      const output = item.output ?? "";
      const result =
        state === "running"
          ? oneLine(item.input)
          : item.exitCode !== undefined && item.exitCode !== 0
            ? `exit ${item.exitCode}`
            : oneLine(lastLine(output)) || oneLine(item.input);
      return {
        id: item.id,
        kind: "shell",
        name: null,
        result,
        count: null,
        detail: output === "" ? `$ ${item.input}` : `$ ${item.input}\n${output}`,
        state: item.outputIndicatesFailure === true ? "failed" : state,
      };
    }
    case "file_change": {
      const counts = [
        item.additions === undefined ? null : `+${item.additions}`,
        item.deletions === undefined ? null : `−${item.deletions}`,
      ]
        .filter((part) => part !== null)
        .join(" ");
      return {
        id: item.id,
        kind: "edit",
        name: null,
        result: counts === "" ? baseName(item.fileName) : `${baseName(item.fileName)} ${counts}`,
        count: null,
        detail: item.diffStr ?? null,
        state,
      };
    }
    case "file_search": {
      const results = item.results ?? [];
      return {
        id: item.id,
        kind: "search",
        name: null,
        result: oneLine(item.pattern ?? "", 40),
        count: state === "running" ? null : results.length,
        detail: results.length === 0 ? null : results.map((result) => result.fileName).join("\n"),
        state,
      };
    }
    case "web_search": {
      const results = item.results ?? [];
      const query = item.patterns?.[0] ?? "";
      return {
        id: item.id,
        kind: "web",
        name: null,
        result: oneLine(query, 40),
        count: state === "running" ? null : results.length,
        detail:
          results.length === 0
            ? null
            : results.map((result) => result.title ?? result.url ?? "").join("\n"),
        state,
      };
    }
    case "dynamic_tool": {
      const output = toolOutputText(item.output);
      const input = stringify(item.input);
      return {
        id: item.id,
        kind: "tool",
        name: toolNameOf(item),
        // What the tool was pointed at reads better than its output's last line (a read's file
        // contents); a tool without a target shows its result.
        result:
          inputSummary(item.input) ?? (output === null ? "" : oneLine(lastLine(output) || output)),
        count: null,
        detail: [input, output].filter((part) => part !== null).join("\n\n") || null,
        state,
      };
    }
    default:
      return null;
  }
}

const MESSAGE_BOT_TOOL = /(?:^|[_.:/-])message_bot$/u;

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * The tool's result. The server sends clients only its summary (`botMessage`);
 * the full result is structured content, or the JSON text MCP sends beside it.
 */
function messageBotResult(output: unknown): Record<string, unknown> | null {
  const direct = record(output);
  const summary = record(direct?.botMessage);
  if (summary !== null) {
    return summary.replyTruncated === true && typeof summary.reply === "string"
      ? { ...summary, reply: `${summary.reply.trimEnd()}…` }
      : summary;
  }
  if (direct !== null && ("status" in direct || "code" in direct)) return direct;
  const structured = record(direct?.structuredContent);
  if (structured !== null) return structured;
  const raw = toolOutputText(output);
  if (raw === null) return null;
  try {
    return record(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** A `message_bot` call as an exchange, or null for any other item. */
function botExchange(item: OrchestrationV2TurnItem): BotExchange | null {
  if (item.type !== "dynamic_tool") return null;
  const name = item.toolName ?? item.title ?? "";
  if (!MESSAGE_BOT_TOOL.test(name)) return null;
  const input = record(item.input);
  const result = messageBotResult(item.output);
  const bot = record(result?.bot);
  const status = text(result?.status);
  const reply = text(result?.reply);
  const state = stepState(item);
  return {
    id: item.id,
    target: text(input?.bot)?.trim() ?? text(bot?.name) ?? "",
    targetId: text(bot?.id),
    targetHandle: text(bot?.handle),
    targetName: text(bot?.name),
    message: text(input?.message) ?? "",
    reply,
    note: text(result?.note) ?? text(result?.message),
    // A refusal comes back as `{ code, message }`, with no status.
    state:
      state === "running"
        ? "running"
        : status === "failed" || (result !== null && status === null)
          ? "failed"
          : status === null
            ? state
            : "done",
  };
}

/** Whether two exchanges went to the same bot. */
export function sameBot(a: BotExchange, b: BotExchange): boolean {
  if (a.targetId !== null && b.targetId !== null) return a.targetId === b.targetId;
  const key = (exchange: BotExchange) =>
    (exchange.targetHandle ?? exchange.target).replace(/^@+/u, "").toLowerCase();
  return key(a) === key(b);
}

function helperName(item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>): string | null {
  if (item.title !== null && item.title.trim() !== "") {
    return formatSubagentDisplayTitle(item.title);
  }
  return PROVIDER_DISPLAY_NAMES[item.driver] ?? null;
}

const epochMs = (value: DateTime.Utc | null) =>
  value === null ? null : DateTime.toEpochMillis(value);

const earliest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);
const latest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.max(a, b);

/**
 * How long a run of steps worked, in whole seconds; null while a step runs or
 * the times are unknown. Under a second rounds up, so it never reads 0s.
 */
export function workedSeconds(
  entry: Pick<Extract<BotChatEntry, { kind: "tools" }>, "tools" | "startedAtMs" | "endedAtMs">,
): number | null {
  if (entry.tools.some((tool) => tool.state === "running")) return null;
  if (entry.startedAtMs === null || entry.endedAtMs === null) return null;
  return Math.max(1, Math.round((entry.endedAtMs - entry.startedAtMs) / 1000));
}

/**
 * The bot conversation as chat entries: the user's messages, the bot's replies,
 * each run of tool calls folded into one block, and each run of helpers into
 * one "Messages from …" block. Reasoning, checkpoints and other bookkeeping
 * stay out of the chat; the normal thread view still shows them.
 */
export function buildBotChatEntries(
  items: ReadonlyArray<Pick<OrchestrationV2ProjectedTurnItem, "item">>,
): BotChatEntry[] {
  const entries: BotChatEntry[] = [];
  for (const { item } of items) {
    const exchange = botExchange(item);
    if (exchange !== null) {
      entries.push({ kind: "messaged", id: item.id, exchange });
      continue;
    }
    const tool = botChatTool(item);
    if (tool !== null) {
      const previous = entries.at(-1);
      const startedAtMs = epochMs(item.startedAt);
      const endedAtMs = epochMs(item.completedAt);
      if (previous?.kind === "tools") {
        entries[entries.length - 1] = {
          ...previous,
          tools: [...previous.tools, tool],
          startedAtMs: earliest(previous.startedAtMs, startedAtMs),
          endedAtMs: latest(previous.endedAtMs, endedAtMs),
        };
      } else {
        entries.push({
          kind: "tools",
          id: `tools:${item.id}`,
          tools: [tool],
          startedAtMs,
          endedAtMs,
        });
      }
      continue;
    }
    switch (item.type) {
      case "user_message":
        if (item.text.trim() === "") break;
        entries.push(
          item.createdBy === "agent" && item.senderThreadId !== undefined
            ? {
                kind: "inbound",
                id: item.id,
                text: item.text,
                senderThreadId: item.senderThreadId,
              }
            : { kind: "user", id: item.id, text: item.text },
        );
        break;
      case "assistant_message":
        if (item.text.trim() !== "" || item.streaming) {
          entries.push({
            kind: "bot",
            id: item.id,
            itemId: item.id,
            text: item.text,
            streaming: item.streaming,
          });
        }
        break;
      case "subagent": {
        const helper: BotChatHelper = {
          id: item.id,
          name: helperName(item),
          text: item.result ?? item.progress ?? null,
          state: stepState(item),
        };
        const previous = entries.at(-1);
        if (previous?.kind === "helpers") {
          entries[entries.length - 1] = { ...previous, helpers: [...previous.helpers, helper] };
        } else {
          entries.push({ kind: "helpers", id: `helpers:${item.id}`, helpers: [helper] });
        }
        break;
      }
      case "error":
        entries.push({ kind: "notice", id: item.id, text: item.failure.message, tone: "error" });
        break;
      case "system_notice":
        entries.push({
          kind: "notice",
          id: item.id,
          text: item.message,
          tone: item.level === "error" ? "error" : "info",
        });
        break;
      default:
        break;
    }
  }
  return entries;
}

/** Distinct helper names, in order of first appearance; `fallback` names an unnamed one. */
export function helperNames(helpers: readonly BotChatHelper[], fallback: string): string[] {
  return [...new Set(helpers.map((helper) => helper.name ?? fallback))];
}
