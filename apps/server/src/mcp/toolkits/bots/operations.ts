// Bot tools stay off the default /mcp list. That list is measured by the agent
// context budget, and official T3 bots are landing upstream. Callers use these
// operations from the bot runtime instead of growing that budget.
import { mentionedHandles } from "@t3tools/bots/mentions";
import type { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMemory from "../../../bots/BotMemory.ts";
import * as BotStore from "../../../bots/BotStore.ts";

export const appendMemory = Effect.fn("bots.appendMemory")(function* (input: {
  readonly botId: BotId;
  readonly note: string;
}) {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;
  const bot = yield* store.get(input.botId);
  if (bot === null) return null;
  const current = (yield* memory.read(bot, "MEMORY.md")) ?? "# Memory\n\n";
  const next = `${current.trimEnd()}\n- ${input.note.trim()}\n`;
  yield* memory.write(bot, "MEMORY.md", next);
  return next;
});

export const handoffMention = Effect.fn("bots.handoffMention")(function* (input: {
  readonly fromBotId: BotId;
  readonly sourceThreadId: string;
  readonly prompt: string;
  readonly depth: number;
}) {
  const store = yield* BotStore.BotStore;
  const handle = mentionedHandles(input.prompt)[0];
  if (handle === undefined) return null;
  const target = yield* store.getByHandle(handle);
  if (target === null) return null;
  return yield* store.handoff({
    fromBotId: input.fromBotId,
    toBotId: target.id,
    sourceThreadId: input.sourceThreadId,
    prompt: input.prompt,
    depth: input.depth,
  });
});
