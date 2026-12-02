import { BotId, ThreadId } from "@t3tools/contracts";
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

const thread = (id: string, owner?: string) => ({
  id: ThreadId.make(id),
  ...(owner === undefined ? {} : { managedByBotId: BotId.make(owner) }),
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
});

describe("botForThread", () => {
  const bots = [card("lumi", "bot-main:lumi", true), card("kai", "bot-main:kai", false)];

  it("shows the bot on its primary and additional chats", () => {
    expect(botForThread(bots, thread("bot-main:kai", "kai"))?.id).toBe("kai");
    expect(botForThread(bots, thread("bot-main:lumi"))?.id).toBe("lumi");
    expect(botForThread(bots, thread("another-chat", "kai"))?.id).toBe("kai");
  });

  it("does not present a helper or ordinary thread as a bot", () => {
    expect(botForThread(bots, thread("thread-123"))).toBeNull();
    const parentId = ThreadId.make("bot-main:kai");
    expect(
      botForThread(bots, {
        ...thread("native-helper", "kai"),
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
      }),
    ).toBeNull();
  });
});
