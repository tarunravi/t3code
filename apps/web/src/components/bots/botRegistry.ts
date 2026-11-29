import { useEffect, useSyncExternalStore } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

export interface BotCard {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly main: boolean;
  readonly character: "lumi" | "kai" | "custom";
  readonly threadId: string | null;
  readonly characterState: "idle" | "thinking" | "speaking" | "error";
  readonly modelPath: string;
  readonly coreScriptUrl: string | null;
  readonly sealed: boolean;
  readonly dailyTokenCap: number | null;
}

let cards: readonly BotCard[] = [];
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

export function loadBotRegistry(): Promise<void> {
  if (loading !== null) return loading;
  loading = (async () => {
    try {
      const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/bots"), {
        credentials: "include",
      });
      if (!response.ok) return;
      const body = (await response.json()) as { bots?: BotCard[] };
      cards = body.bots ?? [];
      emit();
    } catch {
      cards = [];
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export function useBotRegistry(reloadKey: string): readonly BotCard[] {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cards,
    () => cards,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bot list from the server
  useEffect(() => {
    void loadBotRegistry();
  }, [reloadKey]);
  return snapshot;
}

export function botForThread(
  bots: readonly BotCard[],
  threadId: string,
  managedByBotId: string | undefined,
): BotCard | null {
  if (managedByBotId !== undefined) {
    return bots.find((bot) => bot.id === managedByBotId) ?? null;
  }
  return bots.find((bot) => bot.threadId === threadId) ?? bots.find((bot) => bot.main) ?? null;
}
