import type { DesktopPetState } from "@t3tools/contracts";

/** Codex's order: a question beats a failure beats a finished turn beats work in progress. */
const PET_STATE_PRIORITY: Readonly<Record<DesktopPetState, number>> = {
  "needs-input": 4,
  blocked: 3,
  ready: 2,
  working: 1,
  idle: 0,
};

export type PetEventKind = "done" | "failed" | "needs-input";

/** One of a bot's threads, reduced to what the pet needs. */
export interface PetThreadObservation {
  readonly environmentId: string;
  readonly threadId: string;
  readonly state: DesktopPetState;
  /** The latest run, so a finished turn is told apart from the one before it. */
  readonly runId: string | null;
  /** The run finished and nothing holds it open. */
  readonly settled: boolean;
  /** Keys the current question or failure, so each one is announced once. */
  readonly attention: string | null;
  readonly updatedAtMs: number;
}

/**
 * The sidebar status, with a failed run counted as a failure even when the
 * runtime went idle (as the notifier does), until you open the thread after it
 * (as the sidebar does).
 */
export function petSidebarStatus(input: {
  readonly status: string;
  readonly runFailed: boolean;
  readonly threadFailed: boolean;
  readonly failureSeen: boolean;
}): string {
  let status = input.status;
  // An idle runtime after a failed turn reads "waiting"; a running one never comes with a failure.
  if ((status === "ready" || status === "waiting") && (input.runFailed || input.threadFailed)) {
    status = "failed";
  }
  if (status === "failed" && (input.runFailed || input.threadFailed) && input.failureSeen) {
    status = "ready";
  }
  return status;
}

/**
 * What a thread's sidebar status means for the pet. A finished turn only counts
 * as "ready" until you have seen it; after that the pet goes back to idle.
 */
export function petStateFor(input: {
  readonly status: string;
  readonly live: boolean;
  readonly unseenCompletion: boolean;
}): DesktopPetState {
  switch (input.status) {
    case "approval":
    case "input":
    case "request":
      return "needs-input";
    case "failed":
    case "limited":
      return "blocked";
    case "preparing":
    case "working":
      return "working";
    default:
      if (input.live) return "working";
      return input.status === "ready" && input.unseenCompletion ? "ready" : "idle";
  }
}

/**
 * The one-shot a thread's change earns, or null. A turn that was running, or a
 * new run, that settles is "done"; a new failure or question is announced once.
 * Without an earlier observation (first load, a reconnect) nothing is announced,
 * so replayed history never celebrates.
 */
export function petEventFor(
  prior: PetThreadObservation | undefined,
  next: PetThreadObservation,
): { readonly kind: PetEventKind; readonly id: string } | null {
  if (prior === undefined) return null;
  if (next.state === "needs-input" && next.attention !== prior.attention) {
    return { kind: "needs-input", id: `input:${next.threadId}:${next.attention ?? ""}` };
  }
  if (
    next.state === "blocked" &&
    (prior.state !== "blocked" || next.attention !== prior.attention)
  ) {
    return { kind: "failed", id: `failed:${next.threadId}:${next.attention ?? next.runId ?? ""}` };
  }
  if (
    next.settled &&
    next.runId !== null &&
    (prior.state === "working" || (prior.runId !== next.runId && !prior.settled))
  ) {
    return { kind: "done", id: `done:${next.threadId}:${next.runId}` };
  }
  return null;
}

export interface PetBotSummary {
  readonly botId: string;
  readonly main: boolean;
  readonly state: DesktopPetState;
  /** The thread that decided the state, which a click on the pet opens. */
  readonly thread: { readonly environmentId: string; readonly threadId: string } | null;
  readonly updatedAtMs: number;
}

/**
 * A bot's state across its own thread and the threads it manages: the most
 * urgent one wins, the bot's own thread breaks a tie, then the latest activity.
 */
export function summarizePetBot(input: {
  readonly botId: string;
  readonly main: boolean;
  readonly ownThreadId: string | null;
  readonly threads: readonly PetThreadObservation[];
}): PetBotSummary {
  let best: PetThreadObservation | null = null;
  for (const thread of input.threads) {
    if (best === null) {
      best = thread;
      continue;
    }
    const byState = PET_STATE_PRIORITY[thread.state] - PET_STATE_PRIORITY[best.state];
    if (byState > 0) best = thread;
    else if (byState === 0) {
      const own = (candidate: PetThreadObservation) => candidate.threadId === input.ownThreadId;
      if (own(thread) && !own(best)) best = thread;
      else if (own(thread) === own(best) && thread.updatedAtMs > best.updatedAtMs) best = thread;
    }
  }
  // An idle bot opens its own thread.
  const ownThread = input.threads.find((thread) => thread.threadId === input.ownThreadId) ?? null;
  const chosen = best !== null && best.state !== "idle" ? best : (ownThread ?? best);
  return {
    botId: input.botId,
    main: input.main,
    state: best?.state ?? "idle",
    thread:
      chosen === null ? null : { environmentId: chosen.environmentId, threadId: chosen.threadId },
    updatedAtMs: input.threads.reduce((latest, thread) => Math.max(latest, thread.updatedAtMs), 0),
  };
}

/**
 * The bot the one pet shows: the most urgent state, then the main bot, then the
 * latest activity. `others` counts the rest that are busy or waiting.
 */
export function pickPetBot(bots: readonly PetBotSummary[]): {
  readonly winner: PetBotSummary;
  readonly others: number;
} | null {
  let winner: PetBotSummary | null = null;
  for (const bot of bots) {
    if (winner === null) {
      winner = bot;
      continue;
    }
    const byState = PET_STATE_PRIORITY[bot.state] - PET_STATE_PRIORITY[winner.state];
    if (byState > 0) winner = bot;
    else if (byState === 0) {
      if (bot.main && !winner.main) winner = bot;
      else if (bot.main === winner.main && bot.updatedAtMs > winner.updatedAtMs) winner = bot;
    }
  }
  if (winner === null) return null;
  const chosen = winner;
  const others = bots.filter((bot) => bot !== chosen && bot.state !== "idle").length;
  return { winner: chosen, others };
}
