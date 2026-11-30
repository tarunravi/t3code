import { describe, expect, it } from "vite-plus/test";

import { isBotProject, isBotThread } from "./botOwned.ts";

describe("isBotProject", () => {
  it("names the bots' own projects, built-in and custom", () => {
    expect(isBotProject({ id: "bot-project:94099b73" })).toBe(true);
    expect(isBotProject({ id: "bot-project:custom-bot" })).toBe(true);
    expect(isBotProject({ id: "t3code" })).toBe(false);
  });
});

describe("isBotThread", () => {
  const thread = (id: string, projectId = "t3code", managedByBotId?: string) => ({
    id,
    projectId,
    source: { managedByBotId },
  });

  it("names a thread a bot manages", () => {
    expect(isBotThread(thread("t-1", "t3code", "kai"))).toBe(true);
  });

  it("names a bot's main thread from before managedByBotId", () => {
    expect(isBotThread(thread("bot-main:lumi"))).toBe(true);
  });

  it("names any thread in a bot's project, such as the one a new bot chat starts", () => {
    expect(isBotThread(thread("t-2", "bot-project:lumi"))).toBe(true);
  });

  it("leaves normal threads alone", () => {
    expect(isBotThread(thread("t-3"))).toBe(false);
  });
});
