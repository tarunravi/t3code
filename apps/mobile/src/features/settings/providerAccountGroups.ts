import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  accountPoolDefault,
  defaultInstanceIdForDriver,
  MULTI_ACCOUNT_DRIVERS,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerProvider,
  type ServerProviderAuthStatus,
  type ServerProviderModel,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { applicableUsageWindows } from "@t3tools/shared/accountPooling";
import { remainingPercent } from "@t3tools/shared/usageLimits";

export interface ProviderAccount {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly email: string | null;
  readonly authStatus: ServerProviderAuthStatus;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  /** Set on per-model account choices; absent in the account list itself. */
  readonly compatible?: boolean;
}

export interface ModelAccountChoice {
  readonly slug: string;
  readonly name: string;
  readonly instanceId: ProviderInstanceId | null;
  readonly accounts: ReadonlyArray<ProviderAccount>;
}

/**
 * A driver's accounts and the account each model bills from. Kept client-side because mobile
 * does not share web settings code; the shape mirrors the desktop settings logic.
 */
export function providerAccounts(
  driver: ProviderDriverKind,
  providers: ReadonlyArray<ServerProvider>,
  routes: Readonly<Record<string, ProviderInstanceId>>,
  hiddenModels: ReadonlySet<string>,
): {
  readonly accounts: ReadonlyArray<ProviderAccount>;
  readonly billable: ReadonlyArray<ProviderAccount>;
  readonly models: ReadonlyArray<ModelAccountChoice>;
  readonly hasReportedModels: boolean;
} {
  const instances = providers.filter((provider) => provider.driver === driver);
  const nameOf = (provider: ServerProvider) => provider.displayName?.trim() || provider.instanceId;
  const nameCounts = new Map<string, number>();
  for (const provider of instances) {
    nameCounts.set(nameOf(provider), (nameCounts.get(nameOf(provider)) ?? 0) + 1);
  }
  const accounts = instances.map((provider) => {
    const name = nameOf(provider);
    return {
      instanceId: provider.instanceId,
      label: nameCounts.get(name) === 1 ? name : `${name} (${provider.instanceId})`,
      email: provider.auth.email?.trim() || null,
      authStatus: provider.auth.status,
      enabled: provider.enabled,
      isDefault: provider.instanceId === defaultInstanceIdForDriver(driver),
    };
  });
  const billable = accounts.filter((account) => account.enabled);
  const catalog = new Map<string, ServerProviderModel>();
  for (const provider of instances) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if (!catalog.has(model.slug)) catalog.set(model.slug, model);
    }
  }
  const known = new Set(billable.map((account) => account.instanceId));
  const offers = new Map(
    instances.map((provider) => [
      provider.instanceId,
      new Set(provider.models.flatMap((model) => [model.slug, ...(model.aliases ?? [])])),
    ]),
  );
  const enabledModels = [...catalog.values()].filter(
    (model) => model.isCustom || !hiddenModels.has(model.slug),
  );
  const models = enabledModels.map(({ slug, name }) => {
    const routed = Object.hasOwn(routes, slug) ? routes[slug] : undefined;
    const instanceId = routed !== undefined && known.has(routed) ? routed : null;
    return {
      slug,
      name,
      instanceId,
      accounts: billable.map((account) => ({
        ...account,
        compatible: offers.get(account.instanceId)?.has(slug) === true,
      })),
    };
  });
  return { accounts, billable, models, hasReportedModels: catalog.size > 0 };
}

/** An `accountPools` patch that turns a driver's pooling on or off; its default clears the entry. */
export function accountPoolPatch(
  driver: ProviderDriverKind,
  enabled: boolean,
): Record<string, boolean | null> {
  return { [driver]: enabled === accountPoolDefault(driver) ? null : enabled };
}

export type ProviderAccountListEntry =
  | {
      readonly type: "single";
      readonly provider: ServerProvider;
    }
  | {
      readonly type: "driver";
      readonly driver: ProviderDriverKind;
      readonly providers: ServerProvider[];
    };

/** Multi-account instances appear once, at their first account's position in the providers list. */
export function providerAccountListEntries(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderAccountListEntry> {
  const entries: ProviderAccountListEntry[] = [];
  const groups = new Map<ProviderDriverKind, ServerProvider[]>();
  for (const provider of providers) {
    if (!MULTI_ACCOUNT_DRIVERS.has(provider.driver)) {
      entries.push({ type: "single", provider });
      continue;
    }
    let group = groups.get(provider.driver);
    if (group === undefined) {
      group = [];
      groups.set(provider.driver, group);
      entries.push({ type: "driver", driver: provider.driver, providers: group });
    }
    group.push(provider);
  }
  return entries;
}

/** The most spent currently applicable allowance, as remaining percent, when the account reports one. */
export function accountUsageRemainingPercent(
  provider: ServerProvider,
  nowMs: number,
): number | null {
  if (provider.usageLimits === undefined || provider.usageLimits.unavailable !== undefined) {
    return null;
  }
  let mostUsed: ServerProviderUsageWindow | undefined;
  for (const window of applicableUsageWindows(provider, nowMs)) {
    if (mostUsed === undefined || window.usedPercent > mostUsed.usedPercent) mostUsed = window;
  }
  return mostUsed === undefined ? null : remainingPercent(mostUsed);
}

export function createProviderAccount(
  driver: ProviderDriverKind,
  driverLabel: string,
  name: string,
  existingIds: ReadonlySet<string>,
): ProviderInstanceMutation {
  const label = name.trim();
  const id = deriveAvailableInstanceId(
    (value) => deriveInstanceId(driver, value) || `${driver}_account`,
    label,
    existingIds,
  );
  return {
    operation: "create",
    instanceId: ProviderInstanceId.make(id),
    instance: {
      driver,
      enabled: true,
      displayName: `${driverLabel} - ${label}`,
      ...(driver === "codex" ? { config: { enabled: true, setupMode: "managed" } } : {}),
    },
  };
}

export function toggleProviderAccountEnabled(
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  enabled: boolean,
  existing?: ProviderInstanceConfig,
): ProviderInstanceMutation {
  return {
    operation: "upsert",
    instanceId,
    instance: {
      ...(existing ?? { driver }),
      driver,
      enabled,
    },
  };
}
