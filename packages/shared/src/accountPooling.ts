import {
  defaultInstanceIdForDriver,
  MULTI_ACCOUNT_DRIVERS,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";

/**
 * What a driver's adapter knows about its accounts' allowances. Core routing ranks and dedupes
 * accounts through this, so it never reads a driver's window ids itself.
 */
export interface AccountPoolDescriptor {
  /** A bound thread may move to another account when its account runs out. */
  readonly automaticFailover: boolean;
  /** Only accounts with a verified quota scope join automatic placement. */
  readonly requiresPlacementVerification: boolean;
  /** The allowance an instance spends; instances that share it share quota and cooldown. */
  readonly quotaScope: (provider: ServerProvider) => string | undefined;
  /** How much of the allowance gating the model is spent, and the window that stops it. */
  readonly measure: (
    provider: ServerProvider,
    windows: readonly ServerProviderUsageWindow[],
    model: string,
  ) => {
    readonly usedPercent: number | undefined;
    readonly exhausted?: ServerProviderUsageWindow;
  };
}

const email = (provider: ServerProvider) => provider.auth.email?.trim().toLowerCase() || undefined;
const workspace = (provider: ServerProvider) => provider.auth.workspaceId?.trim() || undefined;

function mostConstrained(windows: readonly ServerProviderUsageWindow[]) {
  const window = windows.reduce<ServerProviderUsageWindow | undefined>(
    (current, next) => (!current || next.usedPercent > current.usedPercent ? next : current),
    undefined,
  );
  return {
    usedPercent: window?.usedPercent,
    ...(window && window.usedPercent >= 100 ? { exhausted: window } : {}),
  };
}

const cursor: AccountPoolDescriptor = {
  automaticFailover: true,
  requiresPlacementVerification: false,
  quotaScope: (provider) => email(provider),
  measure: (_provider, windows, model) => {
    const api = windows.find((window) => window.id === "apiPercentUsed");
    if (!/^(auto|default|grok|composer)/.test(model)) return mostConstrained(api ? [api] : []);
    const auto = windows.find((window) => window.id === "autoPercentUsed");
    // Auto models spill over to the API allowance, so they stop only when both are spent.
    return {
      usedPercent:
        auto && api ? Math.min(auto.usedPercent, api.usedPercent) : (auto ?? api)?.usedPercent,
      ...(auto && api && auto.usedPercent >= 100 && api.usedPercent >= 100
        ? { exhausted: api }
        : {}),
    };
  },
};

const antigravity: AccountPoolDescriptor = {
  automaticFailover: true,
  requiresPlacementVerification: false,
  quotaScope: (provider) => {
    const account = email(provider);
    return account && JSON.stringify([account, workspace(provider) ?? null]);
  },
  measure: (_provider, windows, model) => {
    const family = model.match(/^(gemini|claude|gpt)-/)?.[1];
    return mostConstrained(
      windows.filter((window) => {
        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          pool === family ||
          (pool === "3p" && (family === "claude" || family === "gpt"))
        );
      }),
    );
  },
};

// Codex cannot resume a native thread on another account yet, so a thread never leaves its
// account on its own; only new threads are placed.
const codex: AccountPoolDescriptor = {
  automaticFailover: false,
  requiresPlacementVerification: true,
  // Managed sharing, API keys, and custom endpoints report no comparable native allowance.
  quotaScope: (provider) => {
    const account = email(provider);
    const accountWorkspace = workspace(provider);
    return provider.auth.type === "chatgpt" &&
      !provider.auth.subscriptionSharing &&
      !provider.auth.endpoint &&
      account &&
      accountWorkspace
      ? JSON.stringify([account, accountWorkspace])
      : undefined;
  },
  measure: (provider, windows) => {
    // Seat-based plans spend credits only past their plan windows, so the credit cap gates only
    // plans without them.
    const hasPlanWindows = (provider.usageLimits?.windows ?? []).some(
      (window) => window.id === "primary" || window.id === "secondary",
    );
    return mostConstrained(
      windows.filter((window) => window.id !== "individual" || !hasPlanWindows),
    );
  },
};

const descriptors = new Map<string, AccountPoolDescriptor>([
  ["cursor", cursor],
  ["antigravity", antigravity],
  ["codex", codex],
]);

export const accountPoolDescriptor = (driver: ProviderDriverKind) => descriptors.get(driver);

/** The instance id pickers and logical model preferences use for one multi-account driver. */
const logicalProviderInstanceId = (driver: ProviderDriverKind): ProviderInstanceId =>
  defaultInstanceIdForDriver(driver);

/** The logical picker/preference id an instance belongs to; non-account drivers keep their id. */
export function logicalInstanceIdFor(
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): ProviderInstanceId {
  return MULTI_ACCOUNT_DRIVERS.has(driver) ? logicalProviderInstanceId(driver) : instanceId;
}

/** True when a provider instance's catalog offers a model, including through an alias. */
export function providerOffersModel(provider: ServerProvider, model: string): boolean {
  return provider.models.some(
    (candidate) => candidate.slug === model || candidate.aliases?.includes(model) === true,
  );
}

const mergeModelAliases = (
  left: ServerProviderModel,
  right: ServerProviderModel,
): ServerProviderModel => {
  const aliases = [...new Set([...(left.aliases ?? []), ...(right.aliases ?? [])])];
  return {
    ...left,
    ...(aliases.length > 0 ? { aliases } : {}),
    isDefault: left.isDefault === true || right.isDefault === true ? true : undefined,
    isLegacy: left.isLegacy === true || right.isLegacy === true ? true : undefined,
    supportsTextGeneration:
      left.supportsTextGeneration === false && right.supportsTextGeneration === false
        ? false
        : left.supportsTextGeneration,
    capabilities: left.capabilities ?? right.capabilities,
  };
};

/**
 * Unions the catalogs of a logical driver's accounts by model slug. The first account's display
 * metadata wins; aliases, default markers, and missing capabilities are merged so routing can
 * still decide which concrete account is compatible.
 */
export function unionProviderModelCatalog(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProviderModel> {
  const bySlug = new Map<string, ServerProviderModel>();
  for (const provider of providers) {
    for (const model of provider.models) {
      const existing = bySlug.get(model.slug);
      bySlug.set(model.slug, existing === undefined ? model : mergeModelAliases(existing, model));
    }
  }
  return [...bySlug.values()];
}

export function applicableUsageWindows(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
) {
  const providerId = model?.split("/")[0] ?? "";
  return (provider?.usageLimits?.windows ?? []).filter(
    (window) =>
      (model === undefined || window.modelIds === undefined || window.modelIds.includes(model)) &&
      (model === undefined ||
        window.providerIds === undefined ||
        window.providerIds.includes(providerId)) &&
      // A reset that cannot be read still counts, so a spent window is never ignored.
      !(Date.parse(window.resetsAt ?? "") <= now),
  );
}

/** Older measurements no longer compare with fresh ones. */
const STALE_USAGE_MS = 60 * 60_000;

/**
 * The scope two instances of a driver share when they are one physical login, or undefined when
 * the adapter cannot verify it and the driver requires that for automatic placement.
 */
export function accountQuotaScope(provider: ServerProvider): string | undefined {
  const descriptor = accountPoolDescriptor(provider.driver);
  if (descriptor === undefined) return undefined;
  const scope = descriptor.quotaScope(provider);
  if (scope !== undefined) return `${provider.driver}:${scope}`;
  return descriptor.requiresPlacementVerification
    ? undefined
    : `${provider.driver}#${provider.instanceId}`;
}

export interface AccountHeadroom {
  /** `none` when the allowance is unknown or unsupported; stale and missing readings rank last. */
  readonly reading: "fresh" | "stale" | "none";
  readonly usedPercent: number;
  readonly exhausted: ServerProviderUsageWindow | undefined;
}

export function accountHeadroom(
  provider: ServerProvider,
  nowMs: number,
  model: string,
): AccountHeadroom {
  const descriptor = accountPoolDescriptor(provider.driver);
  const windows = applicableUsageWindows(provider, nowMs, model);
  const measurement = descriptor?.measure(provider, windows, model) ?? mostConstrained(windows);
  const limits = provider.usageLimits;
  const checkedMs = Date.parse(limits?.checkedAt ?? "");
  const read =
    measurement.usedPercent !== undefined &&
    limits?.unavailable === undefined &&
    Number.isFinite(checkedMs);
  return {
    reading: !read ? "none" : nowMs - checkedMs <= STALE_USAGE_MS ? "fresh" : "stale",
    usedPercent: Math.max(0, Math.min(100, measurement.usedPercent ?? 0)),
    exhausted: measurement.exhausted,
  };
}

/**
 * Lets duplicate logins share one measurement: each instance reads the freshest usage any
 * instance of its scope reported, so a login probed through one instance counts for all.
 */
export function shareScopeUsage(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> {
  const freshest = new Map<string, ServerProvider["usageLimits"]>();
  for (const provider of providers) {
    const scope = accountQuotaScope(provider);
    const limits = provider.usageLimits;
    if (scope === undefined || limits === undefined || limits.unavailable !== undefined) continue;
    const current = freshest.get(scope);
    if (current === undefined || Date.parse(limits.checkedAt) > Date.parse(current.checkedAt)) {
      freshest.set(scope, limits);
    }
  }
  return providers.map((provider) => {
    const scope = accountQuotaScope(provider);
    const limits = scope === undefined ? undefined : freshest.get(scope);
    return limits === undefined || limits === provider.usageLimits
      ? provider
      : { ...provider, usageLimits: limits };
  });
}

/** The latest cooldown any instance of each scope is under, keyed by instance. */
export function shareScopeCooldowns(
  providers: ReadonlyArray<ServerProvider>,
  cooldowns: ReadonlyMap<ProviderInstanceId, number>,
): ReadonlyMap<ProviderInstanceId, number> {
  const byScope = new Map<string, number>();
  for (const provider of providers) {
    const scope = accountQuotaScope(provider);
    const until = cooldowns.get(provider.instanceId);
    if (scope === undefined || until === undefined) continue;
    byScope.set(scope, Math.max(byScope.get(scope) ?? 0, until));
  }
  const shared = new Map(cooldowns);
  for (const provider of providers) {
    const scope = accountQuotaScope(provider);
    const until = scope === undefined ? undefined : byScope.get(scope);
    if (until !== undefined) {
      shared.set(provider.instanceId, Math.max(shared.get(provider.instanceId) ?? 0, until));
    }
  }
  return shared;
}

const READING_ORDER = { fresh: 0, stale: 1, none: 2 } as const;

/**
 * Each thread just placed on an allowance counts as this much of it spent until usage shows it,
 * up to the cap: simultaneous starts spread across close accounts, but never outweigh a wide gap.
 */
const RESERVED_PERCENT = 5;
const MAX_RESERVED_PERCENT = 20;

/**
 * Orders usable accounts for a model: fresh readings, then stale ones by their last known usage,
 * then accounts without one; within each, least spent first, counting recent placements. A tie
 * keeps the preferred account, so equal or unknown usage never moves a thread.
 */
export function rankPoolAccounts(input: {
  readonly accounts: ReadonlyArray<ServerProvider>;
  readonly model: string;
  readonly nowMs: number;
  readonly preferred: ProviderInstanceId;
  readonly reservations?: ReadonlyMap<string, number>;
}): ReadonlyArray<ServerProvider> {
  const keyed = input.accounts.map((provider) => {
    const scope = accountQuotaScope(provider);
    const headroom = accountHeadroom(provider, input.nowMs, input.model);
    const reserved = scope === undefined ? 0 : (input.reservations?.get(scope) ?? 0);
    return {
      provider,
      reading: READING_ORDER[headroom.reading],
      load:
        (headroom.reading === "none" ? 0 : headroom.usedPercent) +
        Math.min(reserved * RESERVED_PERCENT, MAX_RESERVED_PERCENT),
      preferred: provider.instanceId === input.preferred,
    };
  });
  return keyed
    .sort(
      (left, right) =>
        left.reading - right.reading ||
        left.load - right.load ||
        Number(right.preferred) - Number(left.preferred),
    )
    .map((entry) => entry.provider);
}

/**
 * Whether a pick moves a thread to another account of the driver it runs on, which a send marks
 * as the user's account choice. A pick of another driver is a new placement, so it still pools.
 */
export function isAccountSwitch(input: {
  readonly picked: ProviderInstanceId;
  readonly current: ProviderInstanceId;
  readonly driverOf: (instanceId: ProviderInstanceId) => ProviderDriverKind | undefined;
}): boolean {
  if (input.picked === input.current) return false;
  const driver = input.driverOf(input.picked);
  if (
    driver !== undefined &&
    MULTI_ACCOUNT_DRIVERS.has(driver) &&
    input.picked === defaultInstanceIdForDriver(driver)
  ) {
    // The default id is the logical provider row. Only a pick marked explicit by the picker is an
    // account choice; otherwise an existing thread stays on its bound account server-side.
    return false;
  }
  return driver !== undefined && driver === input.driverOf(input.current);
}
