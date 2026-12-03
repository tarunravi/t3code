import {
  BotComputerNotReadyError,
  BotComputerSpacePolicyError,
  BotComputerStaleGenerationError,
  type BotComputerControlState,
} from "@t3tools/bots/computer";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

/**
 * Per-bot ownership & generation fencing, modeled on `preview/SessionControl`
 * but fencing observe too: every control-state transition bumps `generation`,
 * so a result captured while a handback landed is discarded, never delivered.
 * The lock is in-memory; `BotComputerService` persists the state on boot.
 */

export interface BotComputerControlSnapshot {
  /**
   * `detached` is the dead state: `invalidate` lands here when the binding is
   * evicted, and nothing but the generation bump of a later invalidate can
   * move it again.
   */
  readonly controlState: BotComputerControlState;
  readonly generation: number;
}

type FencedError = BotComputerNotReadyError | BotComputerStaleGenerationError;

export interface BotComputerControl {
  /** Current `{controlState, generation}`. */
  readonly snapshot: Effect.Effect<BotComputerControlSnapshot>;
  /**
   * Run `work` only when the state is `ready` and the generation captured at
   * entry still matches at return. A state flip mid-call discards the result.
   */
  readonly fenced: <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E | FencedError, R>;
  /** The generation a future fenced call will be checked against. */
  readonly generation: Effect.Effect<number>;
  /** Bot asked for help: `ready`/`awaiting_help` → `awaiting_help`; refused while a human drives. */
  readonly requestHelp: Effect.Effect<BotComputerControlSnapshot, BotComputerSpacePolicyError>;
  /** Human takes over: `ready`/`awaiting_help` → `human_control`, generation++. */
  readonly takeControl: Effect.Effect<BotComputerControlSnapshot, BotComputerSpacePolicyError>;
  /** Human hands back: `human_control` → `ready`, generation++. */
  readonly handBack: Effect.Effect<BotComputerControlSnapshot, BotComputerSpacePolicyError>;
  /** `awaiting_help` → `ready` without a viewer ever opening. */
  readonly cancelAwaitingHelp: Effect.Effect<
    BotComputerControlSnapshot,
    BotComputerSpacePolicyError
  >;
  /** Recovery/advance: force the lock back to `ready` (generation++). */
  readonly forceReady: Effect.Effect<BotComputerControlSnapshot>;
  /**
   * Permanently kill this lock: `detached`, generation++. Called wherever the
   * lock is evicted from the live map, so in-flight fenced work started before
   * a detach/rebind/reset discards instead of delivering.
   */
  readonly invalidate: Effect.Effect<void>;
}

export const makeBotComputerControl = Effect.fn("BotComputerControl.make")(function* (
  initial: BotComputerControlSnapshot,
) {
  const state = yield* Ref.make<BotComputerControlSnapshot>(initial);

  const fenced = Effect.fn("BotComputerControl.fenced")(function* <A, E, R>(
    work: Effect.Effect<A, E, R>,
  ) {
    const before = yield* Ref.get(state);
    if (before.controlState !== "ready") {
      return yield* new BotComputerNotReadyError({ controlState: before.controlState });
    }
    const value = yield* work;
    const after = yield* Ref.get(state);
    if (after.generation !== before.generation) {
      return yield* new BotComputerStaleGenerationError({
        expected: before.generation,
        actual: after.generation,
      });
    }
    return value;
  });

  type Decision =
    | { readonly ok: true; readonly next: BotComputerControlSnapshot }
    | { readonly ok: false; readonly reason: string };

  /** Atomic guarded transition; `refuse` returns a reason to stay instead. */
  const guarded = (
    to: Exclude<BotComputerControlState, "detached">,
    refuse: (current: BotComputerControlSnapshot) => string | null,
  ) =>
    Ref.modify(state, (current): readonly [Decision, BotComputerControlSnapshot] => {
      const reason =
        current.controlState === "detached"
          ? "This computer binding was detached; the handle is dead."
          : refuse(current);
      if (reason !== null) return [{ ok: false, reason }, current];
      const next: BotComputerControlSnapshot = {
        controlState: to,
        generation: current.generation + 1,
      };
      return [{ ok: true, next }, next];
    }).pipe(
      Effect.flatMap((decision) =>
        decision.ok
          ? Effect.succeed(decision.next)
          : Effect.fail(new BotComputerSpacePolicyError({ spaceId: "", reason: decision.reason })),
      ),
    );

  const requestHelp = Ref.modify(
    state,
    (current): readonly [Decision, BotComputerControlSnapshot] => {
      // Idempotent: a second request while already awaiting changes nothing.
      if (current.controlState === "awaiting_help") return [{ ok: true, next: current }, current];
      // A dead lock can never ask for help again.
      if (current.controlState === "detached") {
        return [
          { ok: false, reason: "This computer binding was detached; the handle is dead." },
          current,
        ];
      }
      // A human already driving must not lose their epoch to a bot re-asking:
      // handback is what ends human_control, never a bot-side call.
      if (current.controlState === "human_control") {
        return [
          {
            ok: false,
            reason: "A human is already controlling this computer; wait for them to hand it back.",
          },
          current,
        ];
      }
      const next: BotComputerControlSnapshot = {
        controlState: "awaiting_help",
        generation: current.generation + 1,
      };
      return [{ ok: true, next }, next];
    },
  ).pipe(
    Effect.flatMap((decision) =>
      decision.ok
        ? Effect.succeed(decision.next)
        : Effect.fail(new BotComputerSpacePolicyError({ spaceId: "", reason: decision.reason })),
    ),
  );

  const takeControl = guarded("human_control", (current) =>
    current.controlState === "human_control" ? "A human already controls this computer." : null,
  );

  const handBack = guarded("ready", (current) =>
    current.controlState === "human_control"
      ? null
      : `Cannot hand back while ${current.controlState}; nothing is held.`,
  );

  const cancelAwaitingHelp = guarded("ready", (current) =>
    current.controlState === "awaiting_help"
      ? null
      : `Cannot cancel a takeover while ${current.controlState}.`,
  );

  const forceReady = Ref.modify(state, (current) => {
    const next: BotComputerControlSnapshot = {
      controlState: "ready",
      generation: current.generation + 1,
    };
    return [next, next];
  });

  const invalidate = Ref.update(state, (current) =>
    current.controlState === "detached"
      ? current
      : { controlState: "detached" as const, generation: current.generation + 1 },
  );

  return {
    snapshot: Ref.get(state),
    fenced,
    generation: Effect.map(Ref.get(state), (snapshot) => snapshot.generation),
    requestHelp,
    takeControl,
    handBack,
    cancelAwaitingHelp,
    forceReady,
    invalidate,
  };
});
