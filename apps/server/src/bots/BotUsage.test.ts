import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import {
  capRefusalFailureFields,
  nextUsageDayStart,
  recordCompletedTurn,
  usageDay,
} from "./BotUsage.ts";

const storeLayer = BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(":memory:")));
const layerTest = Layer.mergeAll(
  storeLayer,
  BotMemory.layer,
  BotTurnContext.layer.pipe(Layer.provide(Layer.mergeAll(storeLayer, BotMemory.layer))),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("bot token accounting", () => {
  it.layer(layerTest)("turns", (it) => {
    it.effect("records input plus output once, then the usedTokens delta", () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const today = usageDay(yield* DateTime.now);
        const lumi = yield* store.create({
          handle: "meter",
          name: "Meter",
          rolePrompt: "Hello",
          main: true,
          character: "custom",
          memoryRoot: "/tmp/meter",
          dailyTokenCap: 100,
        });
        const threadId = "thread-meter";
        assert.strictEqual(
          yield* recordCompletedTurn({
            botId: lumi.id,
            threadId,
            turnId: "turn-1",
            day: today,
            tokenUsage: { usedTokens: 40, inputTokens: 30, outputTokens: 12 },
          }),
          "recorded",
        );
        assert.strictEqual(yield* store.tokensUsedToday(lumi.id, today), 42);
        assert.strictEqual(
          yield* recordCompletedTurn({
            botId: lumi.id,
            threadId,
            turnId: "turn-1",
            day: today,
            tokenUsage: { usedTokens: 40, inputTokens: 30, outputTokens: 12 },
          }),
          "duplicate",
        );
        assert.strictEqual(yield* store.tokensUsedToday(lumi.id, today), 42);
        assert.strictEqual(
          yield* recordCompletedTurn({
            botId: lumi.id,
            threadId,
            turnId: "turn-2",
            day: today,
            tokenUsage: { usedTokens: 55 },
          }),
          "recorded",
        );
        assert.strictEqual(yield* store.tokensUsedToday(lumi.id, today), 57);
      }),
    );

    it.effect("refuses startTurn once the daily cap is spent", () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const context = yield* BotTurnContext.BotTurnContext;
        const today = usageDay(yield* DateTime.now);
        const lumi = yield* store.create({
          handle: "lumi",
          name: "Lumi",
          rolePrompt: "Hello",
          main: true,
          character: "lumi",
          memoryRoot: "/tmp/lumi",
          dailyTokenCap: 20,
        });
        const thread = { id: ThreadId.make("thread-cap"), managedByBotId: lumi.id };
        yield* context.gate(thread);
        assert.strictEqual(
          yield* recordCompletedTurn({
            botId: lumi.id,
            threadId: thread.id,
            turnId: "turn-cap-1",
            day: today,
            tokenUsage: { usedTokens: 10, inputTokens: 8, outputTokens: 4 },
          }),
          "recorded",
        );
        yield* context.gate(thread);
        assert.strictEqual(
          yield* recordCompletedTurn({
            botId: lumi.id,
            threadId: thread.id,
            turnId: "turn-cap-2",
            day: today,
            tokenUsage: { usedTokens: 40, inputTokens: 20, outputTokens: 10 },
          }),
          "capped",
        );
        assert.strictEqual(yield* store.tokensUsedToday(lumi.id, today), 12);
        const refused = yield* context.gate(thread).pipe(Effect.flip);
        assert.strictEqual(refused._tag, "BotDailyTokenCapError");
        assert.strictEqual(refused.resetAt, nextUsageDayStart(yield* DateTime.now));
        assert.deepStrictEqual(capRefusalFailureFields(refused), {
          class: "usage_limit",
          retryable: false,
          resetAt: refused.resetAt,
        });
        assert.isNull(capRefusalFailureFields(new Error("other")));
        assert.strictEqual(
          refused.message,
          "Lumi's daily token cap is spent (12 of 20). This turn was not started.",
        );
        const kai = yield* store.create({
          handle: "kai",
          name: "Kai",
          rolePrompt: "Calm",
          main: false,
          character: "kai",
          memoryRoot: "/tmp/kai",
          dailyTokenCap: 5,
        });
        yield* store.addTokens(kai.id, today, 5);
        const spent = yield* context
          .gate({ id: ThreadId.make("thread-kai"), managedByBotId: kai.id })
          .pipe(Effect.flip);
        assert.strictEqual(
          spent.message,
          "Kai's daily token cap is spent (5 of 5). This turn was not started.",
        );
      }),
    );
  });
});

describe("cap reset time", () => {
  it("is the next UTC midnight", () => {
    assert.strictEqual(
      nextUsageDayStart(DateTime.makeUnsafe("2026-11-29T23:59:00.000Z")),
      "2026-11-30T00:00:00.000Z",
    );
  });
});
