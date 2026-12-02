import { useAtomValue } from "@effect/atom-react";
import { botModelDefaultsKey, isBotHelperThread } from "@t3tools/client-runtime/state/models";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { BotCharacterId, NewBotInput } from "@t3tools/bots/settings";
import { useEffect, useSyncExternalStore } from "react";

import { fetchPrimaryEnvironment } from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { primaryServerConfigAtom } from "~/state/server";

export interface BotCard {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly main: boolean;
  readonly character: BotCharacterId;
  readonly threadId: string | null;
  readonly characterState: "idle" | "thinking" | "speaking" | "error";
  readonly modelPath: string | null;
  readonly configuredModelPath?: string | null;
  readonly preferredModel?: { readonly instanceId: string; readonly model: string } | null;
  /** The model the bot's threads run on now, and the one it would get without its own. */
  readonly effectiveModel?: { readonly instanceId: string; readonly model: string };
  readonly defaultModel?: { readonly instanceId: string; readonly model: string };
  readonly coreScriptUrl: string | null;
  readonly sealed: boolean;
  readonly dailyTokenCap: number | null;
  /** The voice the bot speaks with, and the configured one (null uses the default). */
  readonly voice?: string;
  readonly configuredVoice?: string | null;
  /** The mascot: a shape id and a palette colour id, already normalised by the server. */
  readonly shape: string;
  readonly color: string;
  /** Opens with the character in the middle and the chat beside it. */
  readonly characterMode?: boolean;
  /** Whether the desktop pet shows this bot (resolved), and the stored choice (null follows Character Mode). */
  readonly pet?: boolean;
  readonly configuredPet?: boolean | null;
}

let cards: readonly BotCard[] = [];
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
let lastModelDefaults: string | undefined;
const botModelDefaultsAtom = Atom.map(primaryServerConfigAtom, (config) =>
  botModelDefaultsKey(config?.settings),
);

function emit() {
  for (const listener of listeners) listener();
}

/** Reloads the bot list, for example after the bot defaults changed the models it shows. */
export function loadBotRegistry(options?: { readonly refresh?: boolean }): Promise<void> {
  if (loading !== null) return options?.refresh ? loading.then(() => loadBotRegistry()) : loading;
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
      return;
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
  readonly characterMode?: boolean | null;
  readonly pet?: boolean | null;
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

export async function archiveBot(handle: string): Promise<boolean> {
  const response = await fetchPrimaryEnvironment(
    resolvePrimaryEnvironmentHttpUrl(`/api/bots/${encodeURIComponent(handle)}`),
    { method: "DELETE" },
  ).catch(() => null);
  if (!response?.ok) return false;
  await loadBotRegistry({ refresh: true });
  if (cards.some((bot) => bot.handle === handle)) {
    cards = cards.filter((bot) => bot.handle !== handle);
    emit();
  }
  return true;
}

/** `POST /api/bots`. Resolves to the new bot, or an error message. */
export async function createBot(
  input: NewBotInput,
): Promise<{ readonly bot: BotCard } | { readonly error: string }> {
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

/** The current bot list, for code outside React. */
export function currentBotRegistry(): readonly BotCard[] {
  return cards;
}

/** Hears every reload of the bot list. */
export function subscribeBotRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBotRegistry(): readonly BotCard[] {
  const modelDefaults = useAtomValue(botModelDefaultsAtom);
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- live server settings invalidate the shared HTTP bot registry
  useEffect(() => {
    if (modelDefaults === "" || lastModelDefaults === modelDefaults) return;
    const refresh = lastModelDefaults !== undefined || cards.length > 0;
    lastModelDefaults = modelDefaults;
    void loadBotRegistry({ refresh });
  }, [modelDefaults]);
  return snapshot;
}

export function botForThread(
  bots: readonly BotCard[],
  thread: Pick<OrchestrationV2ThreadShell, "id" | "managedByBotId" | "lineage" | "delegatedFrom">,
): BotCard | null {
  if (isBotHelperThread(thread)) return null;
  return (
    bots.find((bot) =>
      thread.managedByBotId === undefined
        ? bot.threadId === thread.id
        : bot.id === thread.managedByBotId,
    ) ?? null
  );
}
