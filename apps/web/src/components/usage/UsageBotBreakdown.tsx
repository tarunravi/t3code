import type { EnvironmentId } from "@t3tools/contracts";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { BotTotals } from "@t3tools/shared/usageMerge";
import { T, useLocale } from "gt-react";

import { cn } from "../../lib/utils";
import { BotMascot, botNameColor } from "../bots/BotMascot";
import type { BotCard } from "../bots/botRegistry";

/** Bars of the non-bot row and of bots this client cannot look up. */
const NEUTRAL_BAR = "var(--color-muted-foreground)";

/**
 * Cost and tokens per bot, from the threads each bot ran and the helpers they delegated, with one
 * row for everything no bot spent.
 */
export function UsageBotBreakdown({
  bots,
  cards,
  metric,
  environmentLabels,
  figureClassName,
}: {
  readonly bots: readonly BotTotals[];
  /** The bots store, for names and mascots. */
  readonly cards: readonly BotCard[];
  readonly metric: "tokens" | "cost";
  /** Set when several environments are shown, so their bots can be told apart. */
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string> | null;
  readonly figureClassName: string;
}) {
  const locale = useLocale();
  const sorted =
    metric === "tokens"
      ? bots.toSorted((left, right) => right.totalTokens - left.totalTokens)
      : bots;
  const peak = sorted.reduce(
    (max, bot) => Math.max(max, metric === "tokens" ? bot.totalTokens : bot.costUsd),
    0,
  );
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border text-right text-xs text-muted-foreground">
          <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
          <th className="w-full py-2 text-left font-normal">
            <T>Bot</T>
          </th>
          <th className="py-2 pl-6 font-normal">
            <T>Cost</T>
          </th>
          <th className="hidden py-2 pl-6 font-normal sm:table-cell">
            <T context="column heading, percentage share">Share</T>
          </th>
          <th className="py-2 pr-2 pl-6 font-normal">
            <T>Tokens</T>
          </th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((bot, index) => {
          const value = metric === "tokens" ? bot.totalTokens : bot.costUsd;
          const card =
            bot.botId === null ? null : (cards.find((entry) => entry.id === bot.botId) ?? null);
          const barColor = (card === null ? undefined : botNameColor(card.color)) ?? NEUTRAL_BAR;
          return (
            <tr
              key={bot.botId === null ? "not-a-bot" : `${bot.environmentId}:${bot.botId}`}
              className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
            >
              <td className="py-2.5 pr-3 pl-2 text-left text-xs">{index + 1}</td>
              <td className="py-2.5 text-left whitespace-normal">
                {bot.botId === null ? (
                  <span className="text-muted-foreground">
                    <T context="usage breakdown row for usage outside any bot">Not a bot</T>
                  </span>
                ) : (
                  <span className="flex items-center gap-2 text-foreground">
                    {card === null ? null : (
                      <BotMascot shape={card.shape} color={card.color} size={16} />
                    )}
                    <span>{card?.name ?? bot.botId}</span>
                    {environmentLabels && bot.environmentId !== null ? (
                      <span className="text-xs text-muted-foreground">
                        {environmentLabels.get(bot.environmentId)}
                      </span>
                    ) : null}
                  </span>
                )}
                {value > 0 && peak > 0 ? (
                  <div aria-hidden className={cn("mt-1.5 h-0.5 max-w-48", figureClassName)}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `max(0.5rem, ${(value / peak) * 100}%)`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                ) : null}
              </td>
              <td className={cn("py-2.5 pl-6 text-foreground", figureClassName)}>
                {formatUsd(bot.costUsd, locale)}
              </td>
              <td className={cn("hidden py-2.5 pl-6 sm:table-cell", figureClassName)}>
                {formatPercent(metric === "tokens" ? bot.tokenShare : bot.costShare)}
              </td>
              <td className={cn("py-2.5 pr-2 pl-6", figureClassName)}>
                {formatTokens(bot.totalTokens)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
