import { describe, expect, it } from "@effect/vitest";
import { BotId } from "@t3tools/contracts";

import { buildBotAttribution } from "./UsageBotAttribution.ts";

describe("buildBotAttribution", () => {
  const lumi = BotId.make("lumi");
  const kai = BotId.make("kai");
  const threads = [
    { threadId: "bot-main:lumi", managedByBotId: "lumi", parentThreadId: null },
    { threadId: "bot-thread:kai:1", managedByBotId: "kai", parentThreadId: null },
    { threadId: "helper", managedByBotId: null, parentThreadId: "bot-main:lumi" },
    { threadId: "helper-of-helper", managedByBotId: null, parentThreadId: "helper" },
    { threadId: "human", managedByBotId: null, parentThreadId: null },
    { threadId: "human-child", managedByBotId: null, parentThreadId: "human" },
    { threadId: "loop-a", managedByBotId: null, parentThreadId: "loop-b" },
    { threadId: "loop-b", managedByBotId: null, parentThreadId: "loop-a" },
  ];

  it("gives a bot its own threads and every helper below them", () => {
    const attribution = buildBotAttribution(threads, [
      { sessionId: "s-lumi", threadId: "bot-main:lumi" },
      { sessionId: "s-kai", threadId: "bot-thread:kai:1" },
      { sessionId: "s-helper", threadId: "helper" },
      { sessionId: "s-deep", threadId: "helper-of-helper" },
    ]);
    expect([...attribution]).toEqual([
      ["s-lumi", lumi],
      ["s-kai", kai],
      ["s-helper", lumi],
      ["s-deep", lumi],
    ]);
  });

  it("leaves sessions no bot owns out, including unknown threads and cycles", () => {
    const attribution = buildBotAttribution(threads, [
      { sessionId: "s-human", threadId: "human" },
      { sessionId: "s-child", threadId: "human-child" },
      { sessionId: "s-unknown", threadId: "missing" },
      { sessionId: "s-loop", threadId: "loop-a" },
    ]);
    expect(attribution.size).toBe(0);
  });

  it("keeps the first thread a session was seen on", () => {
    const attribution = buildBotAttribution(threads, [
      { sessionId: "shared", threadId: "bot-thread:kai:1" },
      { sessionId: "shared", threadId: "bot-main:lumi" },
    ]);
    expect(attribution.get("shared")).toBe(kai);
  });
});
