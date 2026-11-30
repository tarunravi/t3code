import { describe, expect, it } from "vite-plus/test";

import { botForThread, type BotCard } from "./botRegistry.ts";

const card = (id: string, threadId: string | null, main: boolean): BotCard => ({
  id,
  handle: id,
  name: id,
  main,
  character: "custom",
  threadId,
  characterState: "idle",
  modelPath: null,
  coreScriptUrl: null,
  sealed: false,
  dailyTokenCap: null,
  shape: "hex",
  color: "blue",
});

describe("botForThread", () => {
  const bots = [card("lumi", "bot-main:lumi", true), card("kai", "bot-main:kai", false)];

  it("shows a bot only on its own thread", () => {
    expect(botForThread(bots, "bot-main:kai", "kai")?.id).toBe("kai");
    expect(botForThread(bots, "bot-main:lumi", undefined)?.id).toBe("lumi");
  });

  it("shows no bot on an ordinary thread, not even the main bot", () => {
    expect(botForThread(bots, "thread-123", undefined)).toBeNull();
  });
});
