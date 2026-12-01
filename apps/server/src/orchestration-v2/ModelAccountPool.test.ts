import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { ACCOUNT_RESERVATION_MS, makeAccountReservations } from "./ModelAccountPool.ts";

describe("account reservations", () => {
  it.effect("let simultaneous placements each see the ones before them", () =>
    Effect.gen(function* () {
      const reservations = yield* makeAccountReservations;
      const seen: number[] = [];
      const place = (key: string) =>
        reservations.withPlacement(
          Effect.gen(function* () {
            const before = (yield* reservations.reservations).get("scope") ?? 0;
            // Another start that does not wait here would read the same count.
            yield* Effect.yieldNow;
            seen.push(before);
            yield* reservations.reserve(key, "scope");
          }),
        );
      yield* Effect.all([place("one"), place("two"), place("three")], {
        concurrency: "unbounded",
      });
      expect(seen.toSorted()).toEqual([0, 1, 2]);
    }),
  );

  it.effect("hold one reservation per key until it expires or is released", () =>
    Effect.gen(function* () {
      const reservations = yield* makeAccountReservations;
      expect(yield* reservations.reserve("create-1", "scope")).toBe(true);
      expect(yield* reservations.reserve("create-1", "scope")).toBe(false);
      expect(yield* reservations.reserve("create-2", "scope")).toBe(true);
      expect((yield* reservations.reservations).get("scope")).toBe(2);
      yield* reservations.release("create-2");
      expect((yield* reservations.reservations).get("scope")).toBe(1);
      yield* TestClock.adjust(ACCOUNT_RESERVATION_MS);
      expect((yield* reservations.reservations).has("scope")).toBe(false);
      // An expired key can count again for a later placement.
      expect(yield* reservations.reserve("create-1", "scope")).toBe(true);
    }),
  );

  it.effect("let a placement that is interrupted release the lock", () =>
    Effect.gen(function* () {
      const reservations = yield* makeAccountReservations;
      const stuck = yield* reservations.withPlacement(Effect.never).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(stuck);
      yield* reservations.withPlacement(reservations.reserve("after", "scope"));
      expect((yield* reservations.reservations).get("scope")).toBe(1);
    }),
  );
});
