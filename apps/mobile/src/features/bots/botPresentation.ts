import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { isBotHelperThread } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

type BotThreadIdentity = Pick<EnvironmentThreadShell, "id" | "lineage" | "delegatedFrom"> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "managedByBotId">;
};

export function isBotManagedThread(thread: BotThreadIdentity): boolean {
  return (
    !isBotHelperThread(thread) &&
    (thread.source.managedByBotId !== undefined || thread.id.startsWith("bot-main:"))
  );
}

export function botForThread(
  bots: ReadonlyArray<EnvironmentBotSummary>,
  thread: BotThreadIdentity | null,
): EnvironmentBotSummary | undefined {
  if (thread === null || isBotHelperThread(thread)) return undefined;
  const botId = thread.source.managedByBotId;
  return botId === undefined
    ? bots.find((bot) => bot.threadId === thread.id)
    : bots.find((bot) => bot.id === botId);
}

export function botThreadPreview(
  message: { readonly text: string } | null | undefined,
): string | null {
  return message?.text.replace(/\s+/gu, " ").trim() || null;
}
