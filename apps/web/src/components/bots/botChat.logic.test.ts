import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import { buildBotChatEntries, helperNames, sameBot, workedSeconds } from "./botChat.logic.ts";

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
      { ...shell("t3", "false", "Command failed", 1), status: "failed" },
      reply("a1", "Done."),
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(["user", "tools", "bot"]);
    const tools = entries[1]!.kind === "tools" ? entries[1]!.tools : [];
    expect(tools.map((tool) => [tool.kind, tool.name, tool.result, tool.state])).toEqual([
      ["shell", null, "62 accounts", "done"],
      ["tool", "salesforce list accounts", "62 pulled", "done"],
      ["shell", null, "exit 1", "failed"],
    ]);
    expect(tools[0]!.detail).toBe("$ ls accounts\na.csv\nb.csv\n62 accounts");
    expect(tools[2]!.detail).toBe("$ false\nCommand failed");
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

  it("times a run of tool calls from the first start to the last finish", () => {
    const timed = (id: string, start: string, end: string) => ({
      ...shell(id, "ls", "ok"),
      startedAt: DateTime.makeUnsafe(start),
      completedAt: DateTime.makeUnsafe(end),
    });
    const entries = entriesOf([
      timed("t1", "2026-11-30T00:00:00.000Z", "2026-11-30T00:00:04.000Z"),
      timed("t2", "2026-11-30T00:00:05.000Z", "2026-11-30T00:00:12.400Z"),
    ]);
    const tools = entries[0]!;
    expect(tools.kind === "tools" ? workedSeconds(tools) : "not tools").toBe(12);
  });

  it("has no worked time while a step runs", () => {
    const entries = entriesOf([{ ...shell("t1", "ls drafts", "draft.md"), status: "running" }]);
    const tools = entries[0]!;
    expect(tools.kind === "tools" ? workedSeconds(tools) : "not tools").toBeNull();
    expect(tools).toMatchObject({
      kind: "tools",
      tools: [{ state: "running", result: "ls drafts", detail: "$ ls drafts\ndraft.md" }],
    });
  });

  it("names a tool's target by file name, and an edit by its file's name", () => {
    const entries = entriesOf([
      {
        ...base("r1"),
        type: "dynamic_tool",
        toolName: "Read",
        input: { path: "/Users/someone/project/src/module0.ts" },
        output: [{ type: "content", content: { type: "text", text: "export const a = 1;" } }],
      },
      {
        ...base("e1"),
        type: "file_change",
        fileName: "/Users/someone/project/src/module0.ts",
        additions: 2,
        deletions: 1,
      },
    ]);
    const tools = entries[0]!.kind === "tools" ? entries[0]!.tools : [];
    expect(tools.map((tool) => tool.result)).toEqual(["module0.ts", "module0.ts +2 −1"]);
    expect(tools[0]!.detail).toContain("export const a = 1;");
  });

  it("turns a message_bot call into an exchange with the reply it got", () => {
    const entries = entriesOf([
      {
        ...base("m1"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_bot",
        input: { bot: "@kai", message: "Is the build green?" },
        output: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: "replied",
                bot: { id: "bot-kai", handle: "kai", name: "Kai" },
                reply: "Green across the board.",
              }),
            },
          ],
        },
      },
      {
        ...base("m2", "running"),
        type: "dynamic_tool",
        toolName: "message_bot",
        input: { bot: "Kai", message: "And the deploy?" },
        output: null,
      },
      {
        ...base("m3"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_bot",
        input: { bot: "lumi", message: "Hi me" },
        output: { code: "invalid_request", message: "A bot can't message itself." },
      },
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(["messaged", "messaged", "messaged"]);
    const [sent, running, refused] = entries.map((entry) =>
      entry.kind === "messaged" ? entry.exchange : null,
    );
    expect(sent).toMatchObject({
      target: "@kai",
      targetId: "bot-kai",
      targetName: "Kai",
      message: "Is the build green?",
      reply: "Green across the board.",
      state: "done",
    });
    expect(running).toMatchObject({ reply: null, state: "running" });
    expect(refused).toMatchObject({ state: "failed", note: "A bot can't message itself." });
    expect(sameBot(sent!, running!)).toBe(true);
    expect(sameBot(sent!, refused!)).toBe(false);
  });

  it("reads the summary the server sends clients instead of the full result", () => {
    const wire = (output: unknown) =>
      compactDynamicToolOutput(output, "mcp__t3-code__message_bot") ?? null;
    const reply = JSON.stringify({
      status: "replied",
      bot: { id: "bot-kai", handle: "kai", name: "Kai" },
      threadId: "bot-main:kai",
      reply: `Green. ${"x".repeat(7_000)}`,
    });
    const refusal = JSON.stringify({ code: "invalid_request", message: "Kai is waiting on you." });
    const entries = entriesOf([
      {
        ...base("w1"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_bot",
        input: { bot: "Kai", message: "Is the build green?" },
        output: wire([{ type: "text", text: reply }]),
      },
      {
        ...base("w2"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__message_bot",
        input: { bot: "Kai", message: "Again?" },
        output: wire([{ type: "text", text: refusal }]),
      },
    ]);
    const [sent, refused] = entries.map((entry) =>
      entry.kind === "messaged" ? entry.exchange : null,
    );
    expect(sent).toMatchObject({ targetId: "bot-kai", targetName: "Kai", state: "done" });
    expect(sent!.reply).toMatch(/^Green\. x+…$/u);
    expect(refused).toMatchObject({ state: "failed", note: "Kai is waiting on you." });
  });

  it("marks a message another thread's agent sent as inbound, never as the user's", () => {
    const entries = entriesOf([
      {
        ...user("u1", "Is the build green?"),
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: "bot-main:lumi",
      },
      { ...user("u2", "thanks"), createdBy: "user", creationSource: "web" },
    ]);
    expect(entries[0]).toMatchObject({
      kind: "inbound",
      text: "Is the build green?",
      senderThreadId: "bot-main:lumi",
    });
    expect(entries[1]).toMatchObject({ kind: "user", text: "thanks" });
  });
});
