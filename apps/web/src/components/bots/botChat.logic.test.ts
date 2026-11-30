import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildBotChatEntries, helperNames } from "./botChat.logic.ts";

const base = (id: string, status: OrchestrationV2TurnItem["status"] = "completed") => ({
  id,
  threadId: "lumi-main",
  runId: "run-1",
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status,
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: "2026-11-30T00:00:00.000Z",
});

const user = (id: string, text: string) => ({ ...base(id), type: "user_message", text });
const reply = (id: string, text: string, streaming = false) => ({
  ...base(id),
  type: "assistant_message",
  text,
  streaming,
});
const shell = (id: string, input: string, output: string, exitCode = 0) => ({
  ...base(id),
  type: "command_execution",
  input,
  output,
  exitCode,
});
const mcp = (id: string, toolName: string, output: unknown) => ({
  ...base(id),
  type: "dynamic_tool",
  toolName,
  input: { q: 1 },
  output,
});
const helper = (id: string, title: string | null, result: string | null, status = "completed") => ({
  ...base(id, status as OrchestrationV2TurnItem["status"]),
  type: "subagent",
  title,
  driver: "codex",
  result,
  progress: undefined,
});

const entriesOf = (items: ReadonlyArray<unknown>) =>
  buildBotChatEntries(items.map((item) => ({ item: item as OrchestrationV2TurnItem })));

describe("buildBotChatEntries", () => {
  it("keeps user messages and bot replies in order", () => {
    const entries = entriesOf([user("u1", "hi"), reply("a1", "Hello!")]);
    expect(entries.map((entry) => entry.kind)).toEqual(["user", "bot"]);
    expect(entries[0]).toMatchObject({ kind: "user", text: "hi" });
    expect(entries[1]).toMatchObject({ kind: "bot", text: "Hello!", streaming: false });
  });

  it("folds a run of tool calls into one block of one-line results", () => {
    const entries = entriesOf([
      user("u1", "pull the accounts"),
      shell("t1", "ls accounts", "a.csv\nb.csv\n62 accounts"),
      mcp("t2", "mcp__salesforce__list_accounts", {
        content: [{ type: "text", text: "62 pulled" }],
      }),
      shell("t3", "false", "", 1),
      reply("a1", "Done."),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(["user", "tools", "bot"]);
    const tools = entries[1]!.kind === "tools" ? entries[1]!.tools : [];
    expect(tools.map((tool) => [tool.kind, tool.name, tool.result, tool.state])).toEqual([
      ["shell", null, "62 accounts", "done"],
      ["tool", "salesforce list accounts", "62 pulled", "done"],
      ["shell", null, "exit 1", "done"],
    ]);
    expect(tools[0]!.detail).toBe("$ ls accounts\na.csv\nb.csv\n62 accounts");
  });

  it("credits a run of helpers in one block", () => {
    const entries = entriesOf([
      helper("h1", "Account Manager", "Sent the Acme threads."),
      helper("h2", "Chief", null, "running"),
      helper("h3", "Account Manager", "Also Globex."),
    ]);
    expect(entries).toHaveLength(1);
    const helpers = entries[0]!.kind === "helpers" ? entries[0]!.helpers : [];
    expect(helpers.map((entry) => [entry.name, entry.state])).toEqual([
      ["Account Manager", "done"],
      ["Chief", "running"],
      ["Account Manager", "done"],
    ]);
    expect(helperNames(helpers, "Helper")).toEqual(["Account Manager", "Chief"]);
  });

  it("names an untitled helper by its provider", () => {
    const entries = entriesOf([helper("h1", null, "ok")]);
    expect(entries[0]).toMatchObject({ kind: "helpers", helpers: [{ name: "Codex" }] });
  });

  it("leaves reasoning and empty replies out, but keeps a reply that is still streaming", () => {
    const entries = entriesOf([
      { ...base("r1"), type: "reasoning", text: "thinking", streaming: false },
      reply("a0", "  "),
      reply("a1", "", true),
    ]);
    expect(entries).toEqual([{ kind: "bot", id: "a1", itemId: "a1", text: "", streaming: true }]);
  });
});
