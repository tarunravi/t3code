import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import {
  botExchange,
  botForExchange,
  buildBotChatEntries,
  helperNames,
  isMessageBotItem,
  receivedSideMessages,
  sameBot,
  sentSideConversation,
  workedSeconds,
} from "./botChat.ts";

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
    expect(entries).toMatchObject([
      { kind: "bot", id: "a1", itemId: "a1", runId: "run-1", text: "", streaming: true },
    ]);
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

const messageBot = (id: string, bot: string, message: string, reply: string | null) => ({
  ...base(id, reply === null ? "running" : "completed"),
  type: "dynamic_tool",
  toolName: "mcp__t3-code__message_bot",
  input: { bot, message },
  output:
    reply === null
      ? null
      : {
          botMessage: {
            status: "replied",
            bot: { id: `bot-${bot}`, handle: bot, name: bot },
            reply,
          },
        },
});

describe("bot exchanges", () => {
  it("recognizes message_bot calls under any server prefix", () => {
    const item = messageBot("m1", "kai", "hi", "hey") as unknown as OrchestrationV2TurnItem;
    expect(isMessageBotItem(item)).toBe(true);
    expect(isMessageBotItem({ ...item, toolName: "read_file" } as OrchestrationV2TurnItem)).toBe(
      false,
    );
    expect(botExchange(user("u1", "hi") as unknown as OrchestrationV2TurnItem)).toBeNull();
  });

  it("finds the target bot by id, then by handle or name", () => {
    const bots = [
      { id: "bot-kai", handle: "kai", name: "Kai" },
      { id: "bot-lumi", handle: "lumi", name: "Lumi" },
    ];
    const answered = botExchange(
      messageBot("m1", "kai", "hi", "hey") as unknown as OrchestrationV2TurnItem,
    )!;
    expect(botForExchange(bots, answered)?.name).toBe("Kai");
    const pending = botExchange(
      messageBot("m2", "@Lumi", "hi", null) as unknown as OrchestrationV2TurnItem,
    )!;
    expect(botForExchange(bots, pending)?.name).toBe("Lumi");
    const unknown = botExchange(
      messageBot("m3", "Grok", "hi", null) as unknown as OrchestrationV2TurnItem,
    )!;
    expect(botForExchange(bots, unknown)).toBeNull();
  });

  it("gathers every exchange with the same bot into one side conversation", () => {
    const entries = entriesOf([
      messageBot("m1", "kai", "Build green?", "Yes."),
      user("u1", "thanks"),
      messageBot("m2", "lumi", "Lunch?", "Sure."),
      messageBot("m3", "kai", "Deploy?", null),
    ]);
    const side = sentSideConversation(entries, "m3");
    expect(side?.anchor.target).toBe("kai");
    expect(side?.messages.map((message) => [message.from, message.text, message.state])).toEqual([
      ["first", "Build green?", "done"],
      ["second", "Yes.", "done"],
      ["first", "Deploy?", "done"],
      ["second", null, "running"],
    ]);
    expect(sentSideConversation(entries, "missing")).toBeNull();
  });

  it("pairs each message another bot sent with the reply that followed", () => {
    const inbound = (id: string, text: string, senderThreadId: string, runId = "run-1") => ({
      ...user(id, text),
      runId,
      createdBy: "agent",
      senderThreadId,
    });
    const entries = entriesOf([
      inbound("i1", "FYI the Sparks are offline.", "bot-main:grok"),
      reply("a1", "Noted."),
      { ...user("u1", "what was that?"), runId: "run-2" },
      { ...reply("a2", "Grok told me the Sparks are offline."), runId: "run-2" },
      inbound("i2", "Ping from someone else", "bot-main:kai", "run-3"),
      inbound("i3", "Back online.", "bot-main:grok", "run-4"),
    ]);
    const fromGrok = (threadId: string) => threadId === "bot-main:grok";
    expect(
      receivedSideMessages(entries, fromGrok, true).map((message) => [
        message.from,
        message.text,
        message.state,
      ]),
    ).toEqual([
      ["first", "FYI the Sparks are offline.", "done"],
      ["second", "Noted.", "done"],
      ["first", "Back online.", "done"],
      ["second", null, "running"],
    ]);
    expect(receivedSideMessages(entries, fromGrok, false)).toHaveLength(3);
  });

  it("uses the answering run's final answer even when more commentary follows", () => {
    const entries = entriesOf([
      {
        ...user("i1", "Is the build green?"),
        runId: "run-1",
        createdBy: "agent",
        senderThreadId: "bot-main:kai",
      },
      { ...reply("a1", "Let me check."), phase: "commentary" },
      { ...reply("a2", "Green across the board."), phase: "final_answer" },
      { ...reply("a3", "One more update."), phase: "commentary" },
      { ...reply("a4", "A background notification."), delivery: "async" },
    ]);
    expect(
      receivedSideMessages(entries, (threadId) => threadId === "bot-main:kai", false).map(
        (message) => [message.from, message.text, message.state],
      ),
    ).toEqual([
      ["first", "Is the build green?", "done"],
      ["second", "Green across the board.", "done"],
    ]);
  });

  it("keeps a received message unanswered when its run has only intermediate text", () => {
    const entries = entriesOf([
      { ...user("i1", "Ping."), createdBy: "agent", senderThreadId: "bot-main:kai" },
      { ...reply("a1", "Checking."), phase: "commentary" },
      { ...reply("a2", "So far…"), phase: "partial_answer" },
    ]);
    const fromKai = (threadId: string) => threadId === "bot-main:kai";
    expect(receivedSideMessages(entries, fromKai, false).map((message) => message.text)).toEqual([
      "Ping.",
    ]);
  });

  it("doesn't take another turn's message as the reply", () => {
    const entries = entriesOf([
      {
        ...user("i1", "Ping."),
        runId: "run-1",
        createdBy: "agent",
        senderThreadId: "bot-main:kai",
      },
      { ...user("u1", "hi"), runId: "run-2" },
      { ...reply("a1", "Hi!"), runId: "run-2" },
    ]);
    const fromKai = (threadId: string) => threadId === "bot-main:kai";
    expect(
      receivedSideMessages(entries, fromKai, false).map((message) => [
        message.from,
        message.text,
        message.state,
      ]),
    ).toEqual([["first", "Ping.", "done"]]);
    expect(
      receivedSideMessages(entries, fromKai, true).map((message) => [
        message.from,
        message.text,
        message.state,
      ]),
    ).toEqual([
      ["first", "Ping.", "done"],
      ["second", null, "running"],
    ]);
  });

  it("shows the answering run's failure where the reply would be", () => {
    const entries = entriesOf([
      {
        ...user("i1", "Ping."),
        runId: "run-1",
        createdBy: "agent",
        senderThreadId: "bot-main:kai",
      },
      {
        ...base("e1"),
        type: "error",
        failure: { message: "The turn crashed." },
      },
    ]);
    expect(
      receivedSideMessages(entries, (threadId) => threadId === "bot-main:kai", false).map(
        (message) => [message.from, message.text, message.note, message.state],
      ),
    ).toEqual([
      ["first", "Ping.", null, "done"],
      ["second", null, "The turn crashed.", "failed"],
    ]);
  });

  it("still guesses the next bot message when the inbound entry carries no run", () => {
    const entries = entriesOf([
      {
        ...user("i1", "Ping."),
        runId: null,
        createdBy: "agent",
        senderThreadId: "bot-main:kai",
      },
      { ...reply("a1", "Pong."), runId: "run-9" },
    ]);
    expect(
      receivedSideMessages(entries, (threadId) => threadId === "bot-main:kai", false).map(
        (message) => [message.from, message.text, message.state],
      ),
    ).toEqual([
      ["first", "Ping.", "done"],
      ["second", "Pong.", "done"],
    ]);
  });
});
