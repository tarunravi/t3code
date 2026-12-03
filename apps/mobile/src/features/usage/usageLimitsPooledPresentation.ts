import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { ServerProvider } from "@t3tools/contracts";
import {
  providersWithLimits,
  type LimitAccount,
  type LimitPool,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const PRIMARY_ACCOUNT_LABEL = msg("Primary account");
const FALLBACK_ACCOUNT_LABEL = msg("Account", { $context: "fallback account name" });

export function emailInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

export function limitAccountInstanceId(account: LimitAccount): string | undefined {
  const input = account.redeem?.input;
  return input && "instanceId" in input ? input.instanceId : undefined;
}

export function isAntigravityProbeFailure(provider: ServerProvider): boolean {
  return (
    provider.driver === "antigravity" && provider.usageLimits?.unavailable?.reason === "probeFailed"
  );
}

/**
 * Cursor pools carry per-account breakdowns inside the summary pool's segments, so hide the
 * redundant individual Cursor pool cards when a summary exists.
 */
export function visibleUsageLimitPools(allPools: readonly LimitPool[]): readonly LimitPool[] {
  const hasCursorSummary = allPools.some((pool) => pool.driver === "cursor" && pool.summary);
  return hasCursorSummary
    ? allPools.filter((pool) => pool.driver !== "cursor" || pool.summary)
    : allPools;
}

export function antigravityPoolInsertIndex(pools: readonly LimitPool[]): number {
  let lastIndex = -1;
  for (let index = 0; index < pools.length; index += 1) {
    if (pools[index]?.driver === "antigravity") lastIndex = index;
  }
  return lastIndex + 1;
}

export interface AntigravityProbeFailureSection {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | undefined;
  readonly email: string | undefined;
  readonly instanceId: string;
  readonly notice: string;
}

export function antigravityProbeFailureSections(
  presentations: LimitPresentations,
  resolve: MessageResolver,
): readonly AntigravityProbeFailureSection[] {
  const sections: AntigravityProbeFailureSection[] = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (!isAntigravityProbeFailure(provider) || !provider.usageLimits) continue;
      const notice = limitsNotice(provider.usageLimits, resolve);
      if (!notice) continue;
      sections.push({
        key: `notice:${environmentId}:${provider.instanceId}`,
        driver: provider.driver,
        displayName: provider.displayName?.trim() || undefined,
        email: provider.auth.email,
        instanceId: provider.instanceId,
        notice: presentations.size > 1 ? `${presentation.entry.target.label} · ${notice}` : notice,
      });
    }
  }
  return sections;
}

export function poolHeadingParts(
  input: {
    readonly driver: LimitPool["driver"];
    readonly displayName?: string | null | undefined;
    readonly email?: string | undefined;
    readonly instanceId?: string | undefined;
    readonly summaryCount?: number | undefined;
  },
  resolve: MessageResolver,
): {
  readonly label: string;
  readonly accountLabel: string | null;
  readonly email: string | undefined;
  readonly summaryCount: number | undefined;
} {
  const driverLabel = providerClients.get(input.driver)?.label ?? String(input.driver);
  const isAcpRegistry = input.driver === "acpRegistry";
  const trimmedName = input.displayName?.trim() || undefined;
  const label = isAcpRegistry && trimmedName ? trimmedName : driverLabel;
  const distinctName =
    isAcpRegistry || trimmedName?.toLowerCase() === label.toLowerCase() ? undefined : trimmedName;
  const accountLabel =
    distinctName ??
    (input.driver === "antigravity" && input.instanceId && !input.email
      ? input.instanceId === input.driver
        ? resolve(PRIMARY_ACCOUNT_LABEL)
        : input.instanceId
      : null);
  return {
    label,
    accountLabel,
    email: input.email,
    summaryCount: input.summaryCount,
  };
}

export function limitAccountDisplayName(account: LimitAccount, resolve: MessageResolver): string {
  const trimmedName = account.displayName?.trim();
  if (trimmedName) return trimmedName;
  const instanceId = limitAccountInstanceId(account);
  if (account.driver === "antigravity" && instanceId && !account.email) {
    return instanceId === account.driver ? resolve(PRIMARY_ACCOUNT_LABEL) : instanceId;
  }
  if (!account.email) return providerClients.get(account.driver)?.label ?? account.driver;
  return emailInitials(account.email) || resolve(FALLBACK_ACCOUNT_LABEL);
}
