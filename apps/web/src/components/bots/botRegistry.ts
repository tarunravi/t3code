import { useEffect, useSyncExternalStore } from "react";

import { fetchPrimaryEnvironment } from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

export interface BotCard {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly main: boolean;
  readonly character: "lumi" | "kai" | "custom";
  readonly threadId: string | null;
  readonly characterState: "idle" | "thinking" | "speaking" | "error";
  readonly modelPath: string | null;
  readonly configuredModelPath?: string | null;
  readonly preferredModel?: { readonly instanceId: string; readonly model: string } | null;
  readonly coreScriptUrl: string | null;
  readonly sealed: boolean;
  readonly dailyTokenCap: number | null;
  /** The voice the bot speaks with, and the configured one (null uses the default). */
  readonly voice?: string;
  readonly configuredVoice?: string | null;
  /** The mascot: a shape id and a palette colour id, already normalised by the server. */
  readonly shape: string;
  readonly color: string;
}

let cards: readonly BotCard[] = [];
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function loadBotRegistry(): Promise<void> {
  if (loading !== null) return loading;
  loading = (async () => {
    try {
      const response = await fetchPrimaryEnvironment(
        resolvePrimaryEnvironmentHttpUrl("/api/bots"),
        {},
      );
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

export interface BotSettingsInput {
  readonly preferredModel?: { readonly instanceId: string; readonly model: string } | null;
  readonly dailyTokenCap?: number | null;
  readonly modelPath?: string | null;
  readonly main?: true;
  readonly voice?: string | null;
  readonly shape?: string | null;
  readonly color?: string | null;
}

/** `PATCH /api/bots/<handle>`. Resolves to an error message, or null when saved. */
export async function saveBotSettings(
  handle: string,
  settings: BotSettingsInput,
): Promise<string | null> {
  try {
    const response = await fetchPrimaryEnvironment(
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${encodeURIComponent(handle)}`),
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      return body?.error ?? `${response.status} ${response.statusText}`;
    }
    await loadBotRegistry();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** `POST /api/bots`. Resolves to the new bot, or an error message. */
export async function createBot(input: {
  readonly name: string;
  readonly shape: string;
  readonly color: string;
}): Promise<{ readonly bot: BotCard } | { readonly error: string }> {
  try {
    const response = await fetchPrimaryEnvironment(resolvePrimaryEnvironmentHttpUrl("/api/bots"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = (await response.json().catch(() => null)) as {
      bot?: BotCard;
      error?: string;
    } | null;
    if (!response.ok || body?.bot === undefined) {
      return { error: body?.error ?? `${response.status} ${response.statusText}` };
    }
    await loadBotRegistry();
    return { bot: body.bot };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** `POST /api/bots/<handle>/threads`. Resolves to the new thread id, or null on failure. */
export async function startBotThread(handle: string): Promise<string | null> {
  try {
    const response = await fetchPrimaryEnvironment(
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${encodeURIComponent(handle)}/threads`),
      { method: "POST" },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { threadId?: string };
    return body.threadId ?? null;
  } catch {
    return null;
  }
}

export function useBotRegistry(): readonly BotCard[] {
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
  }, []);
  return snapshot;
}

export function botForThread(
  bots: readonly BotCard[],
  threadId: string,
  managedByBotId: string | undefined,
): BotCard | null {
  // Only a bot's own thread shows its avatar. Other threads show no dock.
  if (managedByBotId !== undefined) {
    return bots.find((bot) => bot.id === managedByBotId) ?? null;
  }
  return bots.find((bot) => bot.threadId === threadId) ?? null;
}
