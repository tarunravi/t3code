import { billableTokens, type TurnTokenCounts } from "@t3tools/bots/policy";
import type { BotId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as BotStore from "./BotStore.ts";

export class BotDailyTokenCapError extends Schema.TaggedError<BotDailyTokenCapError>()(
  "BotDailyTokenCapError",
  {
    botName: Schema.String,
    used: Schema.Number,
    cap: Schema.Number,
  },
) {
  override get message(): string {
    return `${this.botName}'s daily token cap is spent (${this.used} of ${this.cap}). This turn was not started.`;
  }
}

export const usageDay = (now: DateTime.Utc) => DateTime.formatIso(now).slice(0, 10);

export const capSpentKey = (botId: BotId, day: string) => `cap-spent:${botId}:${day}`;

const billedKey = (turnId: string) => `usage-turn:${turnId}`;

const contextKey = (threadId: string) => `usage-context:${threadId}`;

const previousUsed = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Record one completed provider turn. A second report of the same turn adds nothing. */
export const recordCompletedTurn = Effect.fn("BotUsage.recordCompletedTurn")(function* (input: {
  readonly botId: BotId;
  readonly threadId: string;
  readonly turnId: string;
  readonly tokenUsage: TurnTokenCounts;
  readonly day?: string;
}) {
  const store = yield* BotStore.BotStore;
  if ((yield* store.readJsonSetting(billedKey(input.turnId))) !== null) return "duplicate" as const;
  const day = input.day ?? usageDay(yield* DateTime.now);
  const previous = previousUsed(yield* store.readJsonSetting(contextKey(input.threadId)));
  const adding = billableTokens(input.tokenUsage, previous);
  const recorded = yield* store.addTokens(input.botId, day, adding);
  if (!recorded.ok) yield* store.writeJsonSetting(capSpentKey(input.botId, day), true);
  yield* store.writeJsonSetting(billedKey(input.turnId), adding);
  yield* store.writeJsonSetting(contextKey(input.threadId), input.tokenUsage.usedTokens);
  return recorded.ok ? ("recorded" as const) : ("capped" as const);
});
