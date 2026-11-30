import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

/** How long an account that hit its limit without saying when it resets is skipped. */
export const DEFAULT_ACCOUNT_COOLDOWN_MS = 10 * 60 * 1000;

export interface ModelAccountPoolShape {
  /** Every provider instance's latest snapshot, with its sign-in state and usage limits. */
  readonly providers: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /** Skips an account for new picks until `untilMs`, after it hit a usage limit. */
  readonly coolDown: (instanceId: ProviderInstanceId, untilMs: number) => Effect.Effect<void>;
  readonly cooldowns: Effect.Effect<ReadonlyMap<ProviderInstanceId, number>>;
}

/**
 * What routing knows about a driver's accounts beyond settings. Cooldowns live in memory: after a
 * restart, a thread's own failed run and the reported usage limits still steer it.
 */
export class ModelAccountPool extends Context.Service<ModelAccountPool, ModelAccountPoolShape>()(
  "t3/orchestration-v2/ModelAccountPool",
) {}

export const layer = Layer.effect(
  ModelAccountPool,
  Effect.gen(function* () {
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const cooldowns = yield* Ref.make<ReadonlyMap<ProviderInstanceId, number>>(new Map());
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
    });
  }),
);
