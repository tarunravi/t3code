import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { AccountTotals } from "@t3tools/shared/usageMerge";
import { T, useLocale } from "gt-react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { PROVIDER_PRESENTATION } from "./usageProviders";

function AccountName({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const name = useAtomValue(
    serverEnvironment.providersValueAtom(environmentId),
    (providers) =>
      providers?.find((provider) => provider.instanceId === instanceId)?.displayName?.trim() ??
      null,
  );
  return <>{name || instanceId}</>;
}

/** Cost and tokens per account, for drivers whose usage is read one account at a time. */
export function UsageAccountBreakdown({
  accounts,
  metric,
  environmentLabels,
  figureClassName,
}: {
  readonly accounts: readonly AccountTotals[];
  readonly metric: "tokens" | "cost";
  /** Set when several environments are shown, so their accounts can be told apart. */
  readonly environmentLabels: ReadonlyMap<EnvironmentId, string> | null;
  readonly figureClassName: (account: AccountTotals) => string;
}) {
  const locale = useLocale();
  const sorted =
    metric === "tokens"
      ? accounts.toSorted((left, right) => right.totalTokens - left.totalTokens)
      : accounts;
  const peak = sorted.reduce(
    (max, account) => Math.max(max, metric === "tokens" ? account.totalTokens : account.costUsd),
    0,
  );
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border text-right text-xs text-muted-foreground">
          <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
          <th className="w-full py-2 text-left font-normal">
            <T>Account</T>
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
        {sorted.map((account, index) => {
          const value = metric === "tokens" ? account.totalTokens : account.costUsd;
          const presentation = PROVIDER_PRESENTATION[account.provider];
          const figures = figureClassName(account);
          return (
            <tr
              key={`${account.environmentId}:${account.instanceId}`}
              className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
            >
              <td className="py-2.5 pr-3 pl-2 text-left text-xs">{index + 1}</td>
              <td className="py-2.5 text-left whitespace-normal">
                <span className="flex items-center gap-2 text-foreground">
                  <ProviderInstanceIcon
                    driverKind={presentation.driverKind}
                    displayName={presentation.label}
                    className="size-3.5"
                  />
                  <AccountName
                    environmentId={account.environmentId}
                    instanceId={account.instanceId}
                  />
                  {environmentLabels ? (
                    <span className="text-xs text-muted-foreground">
                      {environmentLabels.get(account.environmentId)}
                    </span>
                  ) : null}
                </span>
                {value > 0 && peak > 0 ? (
                  <div aria-hidden className={cn("mt-1.5 h-0.5 max-w-48", figures)}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `max(0.5rem, ${(value / peak) * 100}%)`,
                        backgroundColor: presentation.color,
                      }}
                    />
                  </div>
                ) : null}
              </td>
              <td className={cn("py-2.5 pl-6 text-foreground", figures)}>
                {formatUsd(account.costUsd, locale)}
              </td>
              <td className={cn("hidden py-2.5 pl-6 sm:table-cell", figures)}>
                {formatPercent(metric === "tokens" ? account.tokenShare : account.costShare)}
              </td>
              <td className={cn("py-2.5 pr-2 pl-6", figures)}>
                {formatTokens(account.totalTokens)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
