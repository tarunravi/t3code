import { normalizeColor } from "@t3tools/bots/look";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { isBotHelperThread } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";

import { themeAccentWithContrast, themeColorWithContrast } from "../../lib/mobileTheme";
import { threadHasUnseenCompletion } from "../threads/threadListV2";

type BotThreadIdentity = Pick<EnvironmentThreadShell, "id" | "lineage" | "delegatedFrom"> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "managedByBotId">;
};

export function isBotManagedThread(thread: BotThreadIdentity): boolean {
  return (
    !isBotHelperThread(thread) &&
    (thread.source.managedByBotId !== undefined || thread.id.startsWith("bot-main:"))
  );
}

export function visibleChatBackgroundTasks(
  thread: (BotThreadIdentity & Pick<EnvironmentThreadShell, "pendingBackgroundTasks">) | null,
): EnvironmentThreadShell["pendingBackgroundTasks"] {
  if (thread === null) return [];
  return isBotManagedThread(thread)
    ? thread.pendingBackgroundTasks.filter((task) => task.kind === "subagent")
    : thread.pendingBackgroundTasks;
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

/** When the row's latest message landed, as ISO text for the message time formatter. */
export function botRowTimestamp(
  message: { readonly updatedAt: DateTime.Utc } | null | undefined,
): string | null {
  return message == null ? null : DateTime.formatIso(message.updatedAt);
}

/** The dot at the end of a bot row: a waiting request outranks an unread reply. */
export function botRowIndicator(
  thread:
    | Pick<
        EnvironmentThreadShell,
        "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "lastVisitedAt"
      >
    | undefined,
): "attention" | "unread" | null {
  if (thread === undefined) return null;
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return "attention";
  return threadHasUnseenCompletion(thread) ? "unread" : null;
}

/**
 * The bot's colour for the user's bubbles in its chat, with text that stays readable on it.
 * Black, white and gray read as no colour at all against the app's surfaces, so those chats
 * keep the theme's own bubble.
 */
export function botChatAccent(
  bot: Pick<EnvironmentBotSummary, "color" | "handle">,
): { readonly fill: string; readonly foreground: string } | null {
  const color = normalizeColor(bot.color, bot.handle);
  if (color.id === "black" || color.id === "white" || color.id === "gray") return null;
  return { fill: color.fill, foreground: themeColorWithContrast(color.eye, color.fill) };
}

/**
 * A bot's name in its own colour, nudged until it reads on `surfaces`. Black and white read as
 * no colour at all, so they keep the theme's own foreground.
 */
export function botNameColor(
  bot: Pick<EnvironmentBotSummary, "color" | "handle">,
  surfaces: ReadonlyArray<string>,
): string | null {
  const color = normalizeColor(bot.color, bot.handle);
  return color.id === "black" || color.id === "white"
    ? null
    : themeAccentWithContrast(color.fill, surfaces);
}
