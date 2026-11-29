// Cursor pattern from R3's BotEventRouter: a sequence at or below the saved cursor is ignored.
import type { CharacterState } from "@t3tools/bots/avatar";
import type { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotStore from "./BotStore.ts";

export type RouterSignal = "turn" | "speak" | "error" | "idle";

export function characterForSignal(signal: RouterSignal): CharacterState {
  switch (signal) {
    case "turn":
      return "thinking";
    case "speak":
      return "speaking";
    case "error":
      return "error";
    case "idle":
      return "idle";
  }
}

export const noteSignal = Effect.fn("BotRouter.noteSignal")(function* (input: {
  readonly botId: BotId;
  readonly sequence: number;
  readonly signal: RouterSignal;
}) {
  const store = yield* BotStore.BotStore;
  const cursor = yield* store.advanceCursor(input.botId, input.sequence);
  if (cursor === "stale") return "stale" as const;
  yield* store.update(input.botId, { characterState: characterForSignal(input.signal) });
  return "applied" as const;
});
