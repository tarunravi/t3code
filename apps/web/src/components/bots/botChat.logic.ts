import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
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

export type BotChatEntry =
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  | {
      readonly kind: "bot";
      readonly id: string;
      readonly itemId: string;
      readonly text: string;
      readonly streaming: boolean;
    }
  | { readonly kind: "tools"; readonly id: string; readonly tools: readonly BotChatTool[] }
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

/** Text a tool returned, from MCP's `{ content: [{ type: "text", text }] }` or a plain value. */
function toolOutputText(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (typeof output === "object" && output !== null && "content" in output) {
    const content = (output as { readonly content: unknown }).content;
    if (Array.isArray(content)) {
      const text = content
        .flatMap((part: unknown) =>
          typeof part === "object" &&
          part !== null &&
          typeof (part as { text?: unknown }).text === "string"
            ? [(part as { text: string }).text]
            : [],
        )
        .join("\n");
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
        result: counts === "" ? item.fileName : `${item.fileName} ${counts}`,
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
        result: output === null ? "" : oneLine(lastLine(output) || output),
        count: null,
        detail: [input, output].filter((part) => part !== null).join("\n\n") || null,
        state,
      };
    }
    default:
      return null;
  }
}

function helperName(item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>): string | null {
  if (item.title !== null && item.title.trim() !== "") {
    return formatSubagentDisplayTitle(item.title);
  }
  return PROVIDER_DISPLAY_NAMES[item.driver] ?? null;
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
    const tool = botChatTool(item);
    if (tool !== null) {
      const previous = entries.at(-1);
      if (previous?.kind === "tools") {
        entries[entries.length - 1] = { ...previous, tools: [...previous.tools, tool] };
      } else {
        entries.push({ kind: "tools", id: `tools:${item.id}`, tools: [tool] });
      }
      continue;
    }
    switch (item.type) {
      case "user_message":
        if (item.text.trim() !== "") entries.push({ kind: "user", id: item.id, text: item.text });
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
