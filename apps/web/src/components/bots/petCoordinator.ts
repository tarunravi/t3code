// @effect-diagnostics globalTimers:off -- A pet event is cleared from the signal after it has played.
import { activityIsLive } from "@t3tools/bots/avatar";
import { avatarModelUrlPath } from "@t3tools/bots/avatarModel";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  DesktopPetSignal,
  DesktopPetState,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import { primaryUrlNeedsBearer } from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { m } from "~/i18n/messages";
import { environmentSummaries } from "~/state/presentation";
import { environmentShell } from "~/state/shell";

import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";

import { hasUnseenCompletion, resolveSidebarThreadStatus } from "../Sidebar.logic";
import { activityOf } from "./botPose.ts";
import {
  currentBotRegistry,
  loadBotRegistry,
  subscribeBotRegistry,
  type BotCard,
} from "./botRegistry.ts";
import {
  petEventFor,
  petSidebarStatus,
  petStateFor,
  pickPetBot,
  summarizePetBot,
  type PetEventKind,
  type PetThreadObservation,
} from "./petSignal.logic.ts";

/** How long a one-shot stays in the signal; the pet plays each event id once. */
const EVENT_HOLD_MS = 8_000;

function statusLine(state: DesktopPetState, limited: boolean): string {
  switch (state) {
    case "needs-input":
      return m(msg("Needs you"));
    case "blocked":
      return limited ? m(msg("Usage limit reached")) : m(msg("Last turn failed"));
    case "ready":
      return m(msg("Done"));
    case "working":
      return m(msg("Working"));
    default:
      return m(msg("Idle"));
  }
}

function observe(
  environmentId: EnvironmentId,
  raw: OrchestrationV2ThreadShell,
): PetThreadObservation & { readonly limited: boolean } {
  const thread = presentThreadShell(environmentId, raw, null);
  const status = petSidebarStatus({
    status: resolveSidebarThreadStatus(thread),
    runFailed: thread.latestRun?.status === "failed",
    threadFailed: raw.status === "failed",
    // Without a failed run to date it, the failure is as old as the thread's last change.
    failureSeen:
      thread.latestRun?.status === "failed"
        ? !hasUnseenRunFailure(thread)
        : (Date.parse(thread.lastVisitedAt ?? "") || 0) >= (Date.parse(thread.updatedAt) || 0),
  });
  const state = petStateFor({
    status,
    live: activityIsLive(activityOf(raw)),
    unseenCompletion: hasUnseenCompletion(thread),
  });
  const run = thread.latestRun;
  const settled = run?.status === "completed" && !monitorHoldsWakeCompletion(raw);
  const request = raw.pendingRuntimeRequest;
  return {
    environmentId,
    threadId: raw.id,
    state,
    runId: run?.runId ?? null,
    settled,
    attention:
      state === "needs-input"
        ? `${status}:${request?.id ?? run?.runId ?? ""}`
        : state === "blocked"
          ? `${status}:${run?.runId ?? ""}`
          : null,
    updatedAtMs: Date.parse(thread.updatedAt) || 0,
    limited: status === "limited",
  };
}

function botThreadIds(bot: BotCard, threads: readonly OrchestrationV2ThreadShell[]): Set<string> {
  const ids = new Set<string>();
  if (bot.threadId !== null) ids.add(bot.threadId);
  for (const thread of threads) {
    if (thread.managedByBotId === bot.id) ids.add(thread.id);
  }
  return ids;
}

/**
 * Feeds the desktop pet from the main window: for every bot with its pet on, it
 * reads that bot's threads, picks the most urgent bot, and sends one signal to
 * the desktop host whenever it changes. A click on the pet opens the thread.
 */
export function startPetCoordinator(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  const bridge = window.desktopBridge;
  if (bridge?.setPetSignal === undefined) return () => {};
  const setPetSignal = bridge.setPetSignal;

  const threadsByEnvironment = new Map<EnvironmentId, readonly OrchestrationV2ThreadShell[]>();
  const shellSubscriptions = new Map<EnvironmentId, () => void>();
  let prior = new Map<string, PetThreadObservation>();
  let event: { kind: PetEventKind; id: string; botId: string } | null = null;
  let eventTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSent = "null";

  const activeThreadId = () =>
    (router.state.matches.at(-1)?.params as { threadId?: string } | undefined)?.threadId ?? null;

  const recompute = () => {
    const bots = currentBotRegistry().filter((bot) => bot.pet === true);
    const allThreads = [...threadsByEnvironment.entries()];
    const next = new Map<string, PetThreadObservation>();
    const summaries = [];
    const limitedBots = new Set<string>();
    for (const bot of bots) {
      const observations: PetThreadObservation[] = [];
      for (const [environmentId, threads] of allThreads) {
        const ids = botThreadIds(bot, threads);
        for (const raw of threads) {
          if (!ids.has(raw.id)) continue;
          const observation = observe(environmentId, raw);
          if (observation.limited) limitedBots.add(bot.id);
          const key = `${environmentId}:${raw.id}`;
          next.set(key, observation);
          observations.push(observation);
          // Without an earlier sighting (first load, a reconnect) nothing is announced.
          const announced = petEventFor(prior.get(key), observation);
          if (announced !== null && announced.id !== event?.id) {
            event = { ...announced, botId: bot.id };
            if (eventTimer !== null) clearTimeout(eventTimer);
            eventTimer = setTimeout(() => {
              event = null;
              eventTimer = null;
              recompute();
            }, EVENT_HOLD_MS);
          }
        }
      }
      summaries.push(
        summarizePetBot({
          botId: bot.id,
          main: bot.main,
          ownThreadId: bot.threadId,
          threads: observations,
        }),
      );
    }
    prior = next;

    const picked = pickPetBot(summaries);
    const bot = picked === null ? undefined : bots.find((card) => card.id === picked.winner.botId);
    let signal: DesktopPetSignal | null = null;
    if (picked !== null && bot !== undefined && picked.winner.thread !== null) {
      const modelUrlPath =
        bot.modelPath === null ? null : avatarModelUrlPath(bot.handle, bot.modelPath);
      const modelUrl =
        modelUrlPath === null
          ? null
          : modelUrlPath.startsWith("/")
            ? resolvePrimaryEnvironmentHttpUrl(modelUrlPath)
            : modelUrlPath;
      const coreScriptUrl =
        bot.coreScriptUrl ??
        resolvePrimaryEnvironmentHttpUrl(`/api/bots/${bot.handle}/avatar/live2dcubismcore.min.js`);
      const ids = new Set(
        [...threadsByEnvironment.values()].flatMap((threads) => [...botThreadIds(bot, threads)]),
      );
      const active = activeThreadId();
      signal = {
        botHandle: bot.handle,
        botName: bot.name,
        modelUrl,
        coreScriptUrl,
        authenticated: primaryUrlNeedsBearer(modelUrl ?? coreScriptUrl),
        shape: bot.shape,
        color: bot.color,
        environmentId: picked.winner.thread.environmentId,
        threadId: picked.winner.thread.threadId,
        state: picked.winner.state,
        event: event !== null && event.botId === bot.id ? { kind: event.kind, id: event.id } : null,
        status: statusLine(picked.winner.state, limitedBots.has(bot.id)),
        others: Math.min(99, picked.others),
        viewing: active !== null && ids.has(active),
      };
    }
    const serialized = JSON.stringify(signal);
    if (serialized === lastSent) return;
    lastSent = serialized;
    void setPetSignal(signal).catch(() => undefined);
  };

  const watch = (environmentId: EnvironmentId) =>
    registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        if (shell.status === "live" && Option.isSome(shell.snapshot)) {
          threadsByEnvironment.set(environmentId, shell.snapshot.value.threads);
        } else {
          // Reconnecting: the next live snapshot is a new baseline, not a change.
          threadsByEnvironment.delete(environmentId);
        }
        recompute();
      },
      { immediate: true },
    );

  const syncEnvironments = () => {
    const ids = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    for (const [environmentId, unsubscribe] of shellSubscriptions) {
      if (ids.has(environmentId)) continue;
      unsubscribe();
      shellSubscriptions.delete(environmentId);
      threadsByEnvironment.delete(environmentId);
    }
    for (const environmentId of ids) {
      if (!shellSubscriptions.has(environmentId)) {
        shellSubscriptions.set(environmentId, watch(environmentId));
      }
    }
    recompute();
  };

  const unsubscribeEnvironments = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncEnvironments,
  );
  const unsubscribeBots = subscribeBotRegistry(recompute);
  const unsubscribeRoute = router.subscribe("onResolved", recompute);
  const unsubscribeOpen = bridge.onPetOpenThread?.((target) => {
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: target.environmentId as EnvironmentId,
        threadId: target.threadId as ThreadId,
      },
    });
  });
  syncEnvironments();
  void loadBotRegistry();

  return () => {
    unsubscribeEnvironments();
    unsubscribeBots();
    unsubscribeRoute();
    unsubscribeOpen?.();
    for (const unsubscribe of shellSubscriptions.values()) unsubscribe();
    shellSubscriptions.clear();
    if (eventTimer !== null) clearTimeout(eventTimer);
    if (lastSent !== "null") void setPetSignal(null).catch(() => undefined);
  };
}
