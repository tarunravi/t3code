import type { ModelSelection, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import { accountHeadroom, accountQuotaScope } from "@t3tools/shared/accountPooling";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

/** How long an account that hit its limit without saying when it resets is skipped. */
export const DEFAULT_ACCOUNT_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * How long a new thread counts against its allowance: one default provider refresh, after which
 * the account's usage reading can show the thread's own spend.
 */
export const ACCOUNT_RESERVATION_MS = 5 * 60 * 1000;

export interface ModelAccountPoolShape {
  /** Every provider instance's latest snapshot, with its sign-in state and usage limits. */
  readonly providers: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /** Skips an account for new picks until `untilMs`, after it hit a usage limit. */
  readonly coolDown: (instanceId: ProviderInstanceId, untilMs: number) => Effect.Effect<void>;
  readonly cooldowns: Effect.Effect<ReadonlyMap<ProviderInstanceId, number>>;
  /**
   * Runs a new thread's placement alone, so threads started together each see the reservations
   * the others took.
   */
  readonly withPlacement: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Counts a new thread against a quota scope; false when `key` already holds one. */
  readonly reserve: (key: string, scope: string) => Effect.Effect<boolean>;
  /** Drops `key`'s reservation, for a placement whose thread was never created. */
  readonly release: (key: string) => Effect.Effect<void>;
  /** Live reservations per quota scope. */
  readonly reservations: Effect.Effect<ReadonlyMap<string, number>>;
  /** Asks these accounts for a new usage reading without waiting for it. */
  readonly refreshUsage: (instanceIds: ReadonlyArray<ProviderInstanceId>) => Effect.Effect<void>;
}

/**
 * What routing knows about a driver's accounts beyond settings. Cooldowns and reservations live in
 * memory: after a restart, a thread's own failed run and the reported usage limits still steer it.
 */
export class ModelAccountPool extends Context.Service<ModelAccountPool, ModelAccountPoolShape>()(
  "t3/orchestration-v2/ModelAccountPool",
) {}

interface Reservation {
  readonly scope: string;
  readonly untilMs: number;
}

/** The placement lock and reservations, apart from the provider registry. */
export const makeAccountReservations = Effect.gen(function* () {
  const lock = yield* Semaphore.make(1);
  const held = yield* Ref.make<ReadonlyMap<string, Reservation>>(new Map());
  const nowMs = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));
  const live = (current: ReadonlyMap<string, Reservation>, now: number) =>
    new Map([...current].filter(([, reservation]) => reservation.untilMs > now));
  return {
    withPlacement: <A, E, R>(effect: Effect.Effect<A, E, R>) => lock.withPermits(1)(effect),
    reserve: (key: string, scope: string) =>
      Effect.flatMap(nowMs, (now) =>
        Ref.modify(held, (current) => {
          const next = live(current, now);
          if (next.has(key)) return [false, next];
          next.set(key, { scope, untilMs: now + ACCOUNT_RESERVATION_MS });
          return [true, next];
        }),
      ),
    release: (key: string) =>
      Ref.update(held, (current) => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      }),
    reservations: Effect.flatMap(nowMs, (now) =>
      Effect.map(Ref.get(held), (current) => {
        const counts = new Map<string, number>();
        for (const { scope } of live(current, now).values()) {
          counts.set(scope, (counts.get(scope) ?? 0) + 1);
        }
        return counts as ReadonlyMap<string, number>;
      }),
    ),
  };
});

/**
 * Counts a new thread against the allowance it starts on, and asks the driver's accounts whose
 * usage reading is stale for a new one, so the next placement compares current numbers.
 * Returns whether this call took the reservation, so a thread that is never created releases it.
 */
export const recordPlacement = Effect.fn("ModelAccountPool.recordPlacement")(function* (
  pool: ModelAccountPoolShape,
  key: string,
  selection: ModelSelection,
) {
  const providers = yield* pool.providers;
  const placed = providers.find((provider) => provider.instanceId === selection.instanceId);
  if (placed === undefined) return false;
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const stale = providers.filter(
    (provider) =>
      provider.driver === placed.driver &&
      accountHeadroom(provider, nowMs, selection.model).reading === "stale",
  );
  if (stale.length > 0) yield* pool.refreshUsage(stale.map((provider) => provider.instanceId));
  const scope = accountQuotaScope(placed);
  return scope === undefined ? false : yield* pool.reserve(key, scope);
});

export const layer = Layer.effect(
  ModelAccountPool,
  Effect.gen(function* () {
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scope = yield* Effect.scope;
    const cooldowns = yield* Ref.make<ReadonlyMap<ProviderInstanceId, number>>(new Map());
    const reservations = yield* makeAccountReservations;
    return ModelAccountPool.of({
      providers: registry.listInstances.pipe(
        Effect.flatMap((instances) =>
          Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot),
        ),
      ),
      coolDown: Effect.fn("ModelAccountPool.coolDown")(function* (instanceId, untilMs) {
        yield* Ref.update(cooldowns, (current) => {
          if ((current.get(instanceId) ?? 0) >= untilMs) return current;
          const next = new Map(current);
          next.set(instanceId, untilMs);
          return next;
        });
      }),
      cooldowns: Ref.get(cooldowns),
      ...reservations,
      // A provider runs one usage refresh at a time and queues at most one more, so this stays
      // bounded however many threads start.
      refreshUsage: Effect.fn("ModelAccountPool.refreshUsage")(function* (instanceIds) {
        for (const instanceId of instanceIds) {
          const instance = yield* registry.getInstance(instanceId);
          if (!instance?.snapshot.refreshUsage) continue;
          yield* instance.snapshot.refreshUsage.pipe(
            Effect.ignoreCause({ log: true }),
            Effect.forkIn(scope, { startImmediately: true }),
          );
        }
      }),
    });
  }),
);
