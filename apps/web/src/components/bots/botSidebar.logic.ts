import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";

import type { BotCard } from "./botRegistry.ts";

type BotThread = Pick<EnvironmentThreadShell, "archivedAt" | "deletedAt" | "runtime" | "source">;

const botThreads = <T extends BotThread>(threads: readonly T[], botId: string) =>
  threads.filter(
    (thread) =>
      thread.source.managedByBotId === botId &&
      thread.archivedAt === null &&
      thread.deletedAt === null,
  );

/**
 * The thread list without bot threads: a bot's row in the Bots section is its
 * only way in. A bot's main thread can predate `managedByBotId`, so the bots'
 * own thread ids count too.
 */
export function withoutBotThreads<
  T extends {
    readonly id: string;
    readonly source: { readonly managedByBotId?: string | undefined };
  },
>(threads: readonly T[], bots: readonly Pick<BotCard, "threadId">[]): T[] {
  const botThreadIds = new Set(
    bots.flatMap((bot) => (bot.threadId === null ? [] : [bot.threadId])),
  );
  return threads.filter(
    (thread) => thread.source.managedByBotId === undefined && !botThreadIds.has(thread.id),
  );
}

/** The main bot first; the rest keep their order. */
export const mainFirst = (bots: readonly BotCard[]): BotCard[] =>
  bots.toSorted((a, b) => Number(b.main) - Number(a.main));

/** A bot is working while any of its threads has a run in progress. */
export const botIsWorking = (threads: readonly BotThread[], botId: string): boolean =>
  botThreads(threads, botId).some((thread) => threadRuntimeIsActive(thread.runtime));

/** The newest visible message across the bot's threads, on one line; null before the first. */
export function botPreview(threads: readonly BotThread[], botId: string): string | null {
  let latest: { readonly text: string; readonly at: number } | null = null;
  for (const thread of botThreads(threads, botId)) {
    const message = thread.source.latestVisibleMessage;
    if (message === null) continue;
    const at = DateTime.toEpochMillis(message.updatedAt);
    if (latest === null || at > latest.at) latest = { text: message.text, at };
  }
  if (latest === null) return null;
  // Markdown markers read as noise in a one-line preview.
  const line = latest.text
    .replace(/[`*_#>~[\]]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length === 0 ? null : line;
}
