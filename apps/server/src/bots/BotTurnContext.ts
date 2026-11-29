// Adapted from R3 Code (MIT): persona and memory join the provider appContext at startTurn.
import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";

export interface BotAppContextEntry {
  readonly key: string;
  readonly text: string;
  readonly updatedAt: string;
}

export class BotTurnContext extends Context.Service<
  BotTurnContext,
  {
    readonly entriesFor: (
      thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
    ) => Effect.Effect<ReadonlyArray<BotAppContextEntry>>;
  }
>()("t3/bots/BotTurnContext") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;

  const entriesFor = Effect.fn("BotTurnContext.entriesFor")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
  ) {
    const bot =
      thread.managedByBotId !== undefined
        ? yield* store.get(thread.managedByBotId).pipe(Effect.orElseSucceed(() => null))
        : yield* store.findByThread(thread.id).pipe(Effect.orElseSucceed(() => null));
    if (bot === null || bot.archivedAt !== null) return [];
    const body = yield* memory.promptContext(bot).pipe(Effect.orElseSucceed(() => bot.rolePrompt));
    const day = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const used = yield* store.tokensUsedToday(bot.id, day).pipe(Effect.orElseSucceed(() => 0));
    const capped =
      bot.dailyTokenCap !== null && used >= bot.dailyTokenCap
        ? "The daily token cap is spent. Do not start new work. Tell the user the cap is spent."
        : null;
    const sealed = bot.sealed
      ? `This bot is sealed. Use only these tools: ${(bot.toolAllowlist ?? []).join(", ") || "none"}.`
      : null;
    return [
      {
        key: `bot_persona_${bot.id}`,
        updatedAt: bot.updatedAt,
        text: [body, capped, sealed].filter((part) => part !== null).join("\n\n"),
      },
    ];
  });

  return BotTurnContext.of({ entriesFor });
});

export const layer = Layer.effect(BotTurnContext, make);
