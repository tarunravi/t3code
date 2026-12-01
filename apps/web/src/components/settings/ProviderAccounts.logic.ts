import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  accountPoolDefault,
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderAuthStatus,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { providerNeedsSignIn } from "@t3tools/shared/usageLimits";

export interface ProviderAccount {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly email: string | null;
  readonly authStatus: ServerProviderAuthStatus | "expired";
  readonly enabled: boolean;
  /** The driver's default instance resets to its defaults instead of going away. */
  readonly isDefault: boolean;
  /** Set on per-model account choices; absent in the account list itself. */
  readonly compatible?: boolean;
}

export interface ModelAccountChoice {
  readonly slug: string;
  readonly name: string;
  /** Null when the model bills from all accounts. */
  readonly instanceId: ProviderInstanceId | null;
  /** The enabled accounts, including those that don't offer this model. */
  readonly accounts: ReadonlyArray<ProviderAccount>;
}

/**
 * A driver's accounts, one per instance, and the account each model bills from. Only enabled
 * models reported by enabled accounts have billing rows.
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
  // Instance names label accounts; emails stay hidden until revealed.
  const nameOf = (provider: ServerProvider) => provider.displayName?.trim() || provider.instanceId;
  const nameCounts = new Map<string, number>();
  for (const provider of instances) {
    nameCounts.set(nameOf(provider), (nameCounts.get(nameOf(provider)) ?? 0) + 1);
  }
  const accounts = instances.map((provider): ProviderAccount => {
    const name = nameOf(provider);
    return {
      instanceId: provider.instanceId,
      label: nameCounts.get(name) === 1 ? name : `${name} (${provider.instanceId})`,
      email: provider.auth.email?.trim() || null,
      authStatus: providerNeedsSignIn(provider) ? "expired" : provider.auth.status,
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
        compatible:
          account.instanceId === instanceId || offers.get(account.instanceId)?.has(slug) === true,
      })),
    };
  });
  return { accounts, billable, models, hasReportedModels: catalog.size > 0 };
}

/** A modelAccounts patch that returns every model pinned to a removed account to all accounts. */
export function routesClearedFor(
  routes: Readonly<Record<string, ProviderInstanceId>>,
  instanceId: ProviderInstanceId,
): Record<string, null> {
  return Object.fromEntries(
    Object.entries(routes)
      .filter(([, target]) => target === instanceId)
      .map(([model]) => [model, null]),
  );
}

/** An `accountPools` patch that turns a driver's pooling on or off; its default clears the entry. */
export function accountPoolPatch(
  driver: ProviderDriverKind,
  enabled: boolean,
): Record<string, boolean | null> {
  return { [driver]: enabled === accountPoolDefault(driver) ? null : enabled };
}

/** The id and label of another account of a driver, named "<Driver> - <name>". */
export function newProviderAccount(
  driver: ProviderDriverKind,
  driverLabel: string,
  name: string,
  existingIds: ReadonlySet<string>,
): { readonly instanceId: string; readonly displayName: string } {
  return {
    instanceId: deriveAvailableInstanceId(
      (label) => deriveInstanceId(driver, label) || `${driver}_account`,
      name,
      existingIds,
    ),
    displayName: `${driverLabel} - ${name.trim()}`,
  };
}
