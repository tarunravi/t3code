import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";

import type {
  ModelCapabilities,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  ServerConfig as T3ServerConfig,
} from "@t3tools/contracts";
import {
  MULTI_ACCOUNT_DRIVERS,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  modelAccountRoute,
  isProviderDriverKind,
  resolveProjectProviderInstanceEnabled,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import {
  buildExplicitProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";
import { providerClients, resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { logicalInstanceIdFor } from "@t3tools/shared/accountPooling";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";

/** The contracts `disallowedProviderMessage` English, as translatable sentences. */
function disallowedProviderText(organization: string | undefined, label: string): string {
  return organization === undefined
    ? m(msg("Your organization policy does not allow the {label} provider.", { label }))
    : m(
        msg("{organization}''s policy does not allow the {label} provider.", {
          organization,
          label,
        }),
      );
}
export type ModelOption = {
  readonly key: string;
  readonly label: string;
  readonly shortName?: string;
  readonly subtitle: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerDriver: string;
  readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly providerIconUrl?: string | undefined;
  readonly accountOptions?: ReadonlyArray<ModelOption>;
  readonly accountLabel?: string;
  readonly explicitAccount?: boolean;
  readonly providerBadge?: {
    readonly displayName: string;
    readonly accentColor?: string;
    readonly showBadge: boolean;
  };
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly isUnavailable?: boolean;
  readonly isHidden?: boolean;
  readonly canHide?: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly selection: ModelSelection;
  readonly providerUpdateRequired?: ProviderUpdateRequired;
  readonly providerSubProviders?: T3ServerConfig["providers"][number]["subProviders"];
};

type ProviderUpdateRequired = Pick<
  T3ServerConfig["providers"][number],
  "driver" | "updateRequiredModels" | "versionAdvisory"
>;

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly models: ReadonlyArray<ModelOption>;
  readonly updateRequired?: ProviderUpdateRequired;
  readonly subProviders?: ModelOption["providerSubProviders"];
};

function providerDisplayLabel(provider: {
  readonly displayName?: string | undefined;
  readonly driver: string;
  readonly instanceId: string;
}): string {
  if (provider.displayName) return provider.displayName;
  if (provider.driver === "codex") return "Codex";
  if (provider.driver === "claudeAgent") return "Claude";
  if (provider.driver === "pi") return "Pi";
  return provider.instanceId;
}

function isProviderEnabledForProject(
  config: T3ServerConfig | null | undefined,
  provider:
    | { readonly instanceId: ModelSelection["instanceId"]; readonly enabled: boolean }
    | undefined,
  projectId: ProjectId | null,
): boolean {
  if (!provider) {
    return false;
  }
  return config?.settings
    ? resolveProjectProviderInstanceEnabled(config.settings, projectId, provider.instanceId)
    : provider.enabled;
}

function isProjectDisabledOverride(
  config: T3ServerConfig | null | undefined,
  instanceId: ModelSelection["instanceId"],
  projectId: ProjectId | null,
): boolean {
  if (!projectId || !config?.settings) {
    return false;
  }
  return (
    config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]
      ?.enabled === false
  );
}

function isDisabledForProject(
  config: T3ServerConfig | null | undefined,
  provider:
    | { readonly instanceId: ModelSelection["instanceId"]; readonly enabled: boolean }
    | undefined,
  instanceId: ModelSelection["instanceId"],
  projectId: ProjectId | null,
): boolean {
  if (isProjectDisabledOverride(config, instanceId, projectId)) {
    return true;
  }
  return provider !== undefined && !isProviderEnabledForProject(config, provider, projectId);
}

function selectionDriver(
  config: T3ServerConfig | null | undefined,
  instanceId: ModelSelection["instanceId"],
): string | undefined {
  return (
    config?.providers.find((candidate) => candidate.instanceId === instanceId)?.driver ??
    config?.settings?.providerInstances[instanceId]?.driver
  );
}

/** Whether the environment's managed policy leaves this driver out; the server refuses its turns. */
function isDriverDisallowed(config: T3ServerConfig | null | undefined, driver: string | undefined) {
  return (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(config?.managedPolicy, driver)
  );
}

function normalizeSelectionOptions(
  selection: ModelSelection,
  capabilities: ModelCapabilities | null,
): ModelSelection {
  if (!capabilities) {
    return selection;
  }
  if (!selection.options?.length) {
    return { instanceId: selection.instanceId, model: selection.model };
  }
  const options = buildExplicitProviderOptionSelectionsFromDescriptors(
    getProviderOptionDescriptors({
      caps: capabilities,
      selections: selection.options,
    }),
    selection.options,
  );
  return options
    ? { ...selection, options }
    : {
        instanceId: selection.instanceId,
        model: selection.model,
      };
}

/** The config as a project at `cwd` sees it, with that project's own provider models. */
export function serverConfigForCwd<C extends T3ServerConfig | null | undefined>(
  config: C,
  cwd: string | null,
): C {
  if (!config) return config;
  const providers = resolveProvidersForCwd(config.providers, cwd);
  return providers === config.providers ? config : { ...config, providers };
}

function logicalAccountDriver(driver: string): ProviderDriverKind | null {
  return isProviderDriverKind(driver) && MULTI_ACCOUNT_DRIVERS.has(driver) ? driver : null;
}

function logicalProviderLabel(driver: ProviderDriverKind): string {
  return providerClients.get(driver)?.label ?? driver;
}

/** Logical catalogs read the driver's logical preferences plus legacy per-account entries. */
export function modelPreferenceInstanceIds(
  config: Pick<T3ServerConfig, "providers" | "settings"> | null | undefined,
  provider: Pick<T3ServerConfig["providers"][number], "driver" | "instanceId">,
): ReadonlyArray<ModelSelection["instanceId"]> {
  if (!MULTI_ACCOUNT_DRIVERS.has(provider.driver)) return [provider.instanceId];
  const ids = new Set([defaultInstanceIdForDriver(provider.driver), provider.instanceId]);
  for (const candidate of config?.providers ?? []) {
    if (candidate.driver === provider.driver) ids.add(candidate.instanceId);
  }
  for (const [id, instance] of Object.entries(config?.settings?.providerInstances ?? {})) {
    if (instance.driver === provider.driver) ids.add(id as ModelSelection["instanceId"]);
  }
  return [...ids];
}

export function modelPreferencesForProvider(
  config: Pick<T3ServerConfig, "providers" | "settings"> | null | undefined,
  provider: Pick<T3ServerConfig["providers"][number], "driver" | "instanceId">,
) {
  const hiddenModels = new Set<string>();
  const ordered: string[] = [];
  for (const instanceId of modelPreferenceInstanceIds(config, provider)) {
    const preferences = config?.settings?.providerModelPreferences?.[instanceId];
    for (const model of preferences?.hiddenModels ?? []) hiddenModels.add(model);
    for (const model of preferences?.modelOrder ?? []) {
      if (!ordered.includes(model)) ordered.push(model);
    }
  }
  return { hiddenModels, modelOrder: ordered };
}

export function automaticRoutingModelOption(option: ModelOption): ModelOption {
  return option.accountOptions
    ? {
        ...option,
        selection: {
          ...option.selection,
          instanceId: ProviderInstanceId.make(option.providerKey),
        },
      }
    : option;
}

/** Keep account-specific options intact so a row always sends the chosen account's capabilities. */
function mergeLogicalAccountOptions(
  input: ReadonlyArray<ModelOption>,
  config: T3ServerConfig | null | undefined,
  current: ModelSelection | null,
  projectId: ProjectId | null,
  accountProviders: ReadonlyArray<T3ServerConfig["providers"][number]>,
): ReadonlyArray<ModelOption> {
  const rows = new Map<string, ModelOption[]>();
  const aliases = new Map<string, ModelOption[]>();
  const providers = new Map(config?.providers.map((provider) => [provider.instanceId, provider]));
  const modelAliases = new Map<string, ReadonlyArray<string> | undefined>(
    config?.providers.flatMap((provider) =>
      provider.models.map(
        (model) => [`${provider.instanceId}:${model.slug}`, model.aliases] as const,
      ),
    ),
  );
  for (const option of input) {
    const key = `${option.providerKey}:${option.selection.model}`;
    const row = rows.get(key);
    if (row) row.push(option);
    else rows.set(key, [option]);
    for (const alias of modelAliases.get(option.key) ?? []) {
      const aliasKey = `${option.providerKey}:${alias}`;
      const entries = aliases.get(aliasKey);
      if (entries) entries.push(option);
      else aliases.set(aliasKey, [option]);
    }
  }
  const merged = [...rows.entries()].map(([key, row]) => {
    const first = row[0]!;
    const driver = logicalAccountDriver(first.providerDriver);
    if (!driver) return first;
    const slug = first.selection.model;
    const candidates = [...row];
    for (const alias of aliases.get(key) ?? []) {
      if (
        !candidates.some((option) => option.selection.instanceId === alias.selection.instanceId)
      ) {
        candidates.push({
          ...alias,
          selection: { instanceId: alias.selection.instanceId, model: slug },
        });
      }
    }
    const preferred = config?.settings?.modelAccounts
      ? modelAccountRoute(config.settings, driver, slug, projectId)
      : undefined;
    const available = candidates.filter((option) => !option.isUnavailable);
    const currentOption = available.find(
      (option) => option.selection.instanceId === current?.instanceId,
    );
    const chosen =
      available.find((option) => option.selection.instanceId === preferred) ??
      currentOption ??
      available.find(
        (option) => option.selection.instanceId === defaultInstanceIdForDriver(driver),
      ) ??
      available[0] ??
      first;
    // Account choices list every known account of the logical provider. Accounts missing from
    // this model's catalog stay present but unavailable, matching the desktop picker's disabled
    // per-account compatibility affordance.
    const choiceCandidates = [...candidates];
    for (const provider of accountProviders) {
      if (
        provider.driver !== driver ||
        choiceCandidates.some((option) => option.selection.instanceId === provider.instanceId)
      ) {
        continue;
      }
      choiceCandidates.push({
        ...first,
        selection: { instanceId: provider.instanceId, model: slug },
        capabilities: null,
        isUnavailable: true,
      });
    }
    const rawAccountLabel = (id: ModelSelection["instanceId"]) => {
      const snapshot = providers.get(id);
      const instance = config?.settings?.providerInstances[id];
      return resolveProviderInstanceDisplayName({
        instanceId: id,
        driver,
        displayName: snapshot?.displayName ?? instance?.displayName,
      });
    };
    const labelCounts = new Map<string, number>();
    for (const option of choiceCandidates) {
      const label = rawAccountLabel(option.selection.instanceId);
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    }
    const accountOptions = choiceCandidates.map((option) => {
      const id = option.selection.instanceId;
      const label = rawAccountLabel(id);
      return {
        ...option,
        key,
        providerKey: defaultInstanceIdForDriver(driver),
        accountLabel: labelCounts.get(label) === 1 ? label : `${label} (${id})`,
        explicitAccount: true,
      };
    });
    return {
      ...chosen,
      key,
      providerKey: defaultInstanceIdForDriver(driver),
      providerBadge: undefined,
      providerLabel: logicalProviderLabel(driver),
      accountOptions,
      isDefault: row.some((option) => option.isDefault),
      isLegacy: row.every((option) => option.isLegacy),
    };
  });

  // Per-account catalogs only contain their own models, so sorting before the union lets the
  // first account's exclusive models jump ahead of the driver's logical order. Reorder each
  // logical provider's subsequence after merging; unrelated providers keep their positions.
  const result = [...merged];
  const logicalProviderKeys = new Set(
    merged.flatMap((option) =>
      logicalAccountDriver(option.providerDriver) ? [option.providerKey] : [],
    ),
  );
  for (const providerKey of logicalProviderKeys) {
    const indexes = merged.flatMap((option, index) =>
      option.providerKey === providerKey ? [index] : [],
    );
    const first = indexes[0] === undefined ? undefined : merged[indexes[0]];
    const driver = first === undefined ? null : logicalAccountDriver(first.providerDriver);
    const provider =
      driver === null
        ? undefined
        : (config?.providers ?? []).find((candidate) => candidate.driver === driver);
    if (driver === null || provider === undefined) continue;
    const order = new Map(
      modelPreferencesForProvider(config, provider).modelOrder.map(
        (slug, index) => [slug, index] as const,
      ),
    );
    const rank = (model: string) => order.get(model) ?? Number.MAX_SAFE_INTEGER;
    const ordered = indexes
      .map((index) => merged[index]!)
      .sort((left, right) => rank(left.selection.model) - rank(right.selection.model));
    indexes.forEach((index, position) => {
      result[index] = ordered[position]!;
    });
  }
  return result;
}

export function modelOptionForSelection(
  options: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | undefined {
  if (!selection) return undefined;
  for (const option of options) {
    if (option.selection.model !== selection.model) continue;
    if (option.selection.instanceId === selection.instanceId) return option;
    const account = option.accountOptions?.find(
      (entry) => entry.selection.instanceId === selection.instanceId,
    );
    if (account) return account;
    if (option.accountOptions !== undefined && option.providerKey === selection.instanceId) {
      return option;
    }
  }
  return undefined;
}

/** Require explicit projectId or null so omissions cannot bypass project provider disablement. */
export function isModelSelectionUnavailable(
  config: T3ServerConfig | null | undefined,
  selection: ModelSelection | null | undefined,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) {
    return false;
  }
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  if (isDisabledForProject(config, provider, selection.instanceId, projectId)) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (isDriverDisallowed(config, driver)) {
    return true;
  }
  return (
    driver === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !provider.models.some(
        (model) => model.slug === selection.model || model.aliases?.includes(selection.model),
      ))
  );
}

export function describeUnavailableModelSelection(
  config: T3ServerConfig | null | undefined,
  selection: ModelSelection,
  projectId: ProjectId | null,
): { readonly title: string; readonly detail: string } {
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const driver = selectionDriver(config, selection.instanceId);
  if (isDriverDisallowed(config, driver)) {
    const label = providerDisplayLabel({
      driver: driver ?? selection.instanceId,
      displayName:
        provider?.displayName ??
        config?.settings?.providerInstances[selection.instanceId]?.displayName,
      instanceId: selection.instanceId,
    });
    return {
      title: m(msg("Provider not allowed")),
      detail: m(
        msg("{message} Choose another model.", {
          message: disallowedProviderText(config?.managedPolicy?.organization, label),
        }),
      ),
    };
  }
  return isDisabledForProject(config, provider, selection.instanceId, projectId)
    ? {
        title: m(msg("Model turned off for this project")),
        detail: m(msg("Turn it back on from web or desktop, or choose another model.")),
      }
    : {
        title: m(msg("{provider} model unavailable", { provider: "Antigravity" })),
        detail: m(
          msg("Set up {provider} on web or desktop, or choose another model.", {
            provider: "Antigravity",
          }),
        ),
      };
}

export function resolveSelectableModelSelection(
  config: T3ServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  if (!selection || !config) {
    return selection;
  }
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (driver === "antigravity") {
    return isProjectDisabledOverride(config, selection.instanceId, projectId) ? null : selection;
  }
  return provider &&
    isProviderEnabledForProject(config, provider, projectId) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated"
    ? selection
    : null;
}

export function resolveDefaultableModelSelection(
  config: T3ServerConfig | null | undefined,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): ModelSelection | null {
  const usable = resolveSelectableModelSelection(config, selection, projectId);
  if (!usable || !config) {
    return usable;
  }
  const provider = config.providers.find((candidate) => candidate.instanceId === usable.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === usable.model);
  return provider?.driver !== "antigravity" && model?.isLegacy === true ? null : usable;
}

export function resolveNewTaskModelSelection(input: {
  readonly draftSelection: ModelSelection | null;
  readonly projectDefaultSelection: ModelSelection | null;
  readonly stickySelection: ModelSelection | null;
  readonly modelOptions: ReadonlyArray<ModelOption>;
}): ModelSelection | null {
  return (
    input.draftSelection ??
    input.projectDefaultSelection ??
    input.stickySelection ??
    input.modelOptions.find((option) => option.isDefault && !option.isUnavailable)?.selection ??
    input.modelOptions.find((option) => !option.isUnavailable)?.selection ??
    null
  );
}

// Rows built after a pick on another instance carry no options for the thread's own model.
export function withStoredThreadModelOptions(
  selection: ModelSelection,
  stored: ModelSelection,
): ModelSelection {
  if (
    (selection.options?.length ?? 0) > 0 ||
    !stored.options?.length ||
    selection.instanceId !== stored.instanceId ||
    selection.model !== stored.model
  ) {
    return selection;
  }
  return { ...selection, options: stored.options };
}

export function buildModelOptions(
  config: T3ServerConfig | null | undefined,
  fallbackModelSelection: ModelSelection | null,
  providerInstanceId: ModelSelection["instanceId"] | undefined,
  projectId: ProjectId | null,
  includeHidden = false,
): ReadonlyArray<ModelOption> {
  const options = new Map<string, ModelOption>();
  const lockedProvider = config?.providers.find(
    (provider) => provider.instanceId === providerInstanceId,
  );
  const matchesLockedProvider = (provider: T3ServerConfig["providers"][number]) => {
    if (providerInstanceId === undefined || provider.instanceId === providerInstanceId) return true;
    if (!lockedProvider || provider.driver !== lockedProvider.driver) return false;
    const groupKey = lockedProvider.continuation?.groupKey;
    if (groupKey) return provider.continuation?.groupKey === groupKey;
    return provider.driver !== "antigravity";
  };
  const registryAgentId = (instanceId: ModelSelection["instanceId"]) => {
    const configValue = config?.settings?.providerInstances[instanceId]?.config;
    if (configValue === null || typeof configValue !== "object") return undefined;
    const agentId = "agentId" in configValue ? configValue.agentId : undefined;
    return "source" in configValue && configValue.source === "local"
      ? undefined
      : typeof agentId === "string"
        ? agentId.trim() || undefined
        : undefined;
  };
  const badgeEntries = (config?.providers ?? []).map((provider) => ({
    driverKind: provider.driver,
    enabled: provider.enabled,
    acpRegistryAgentId: registryAgentId(provider.instanceId),
  }));
  const providerBadgeFor = (instanceId: ModelSelection["instanceId"]) => {
    const snapshot = config?.providers.find((provider) => provider.instanceId === instanceId);
    const instance = config?.settings?.providerInstances[instanceId];
    const driver = snapshot?.driver ?? instance?.driver;
    if (!driver) return undefined;
    const accentColor = normalizeProviderAccentColor(
      snapshot?.accentColor ?? instance?.accentColor,
    );
    return {
      displayName: resolveProviderInstanceDisplayName({
        instanceId,
        driver,
        displayName: snapshot?.displayName ?? instance?.displayName,
      }),
      ...(accentColor ? { accentColor } : {}),
      showBadge: shouldShowInstanceBadge(
        {
          driverKind: driver,
          accentColor,
          acpRegistryAgentId: registryAgentId(instanceId),
          enabled: snapshot?.enabled ?? instance?.enabled ?? false,
        },
        badgeEntries,
      ),
    };
  };

  for (const provider of config?.providers ?? []) {
    if (
      !matchesLockedProvider(provider) ||
      isDriverDisallowed(config, provider.driver) ||
      !isProviderEnabledForProject(config, provider, projectId) ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      (provider.driver === "antigravity" && provider.availability === "unavailable")
    ) {
      continue;
    }

    const logicalDriver = logicalAccountDriver(provider.driver);
    const logicalInstanceId = logicalDriver
      ? logicalInstanceIdFor(provider.instanceId, logicalDriver)
      : provider.instanceId;
    const providerLabel = logicalDriver
      ? logicalProviderLabel(logicalDriver)
      : providerDisplayLabel(provider);
    const providerBadge = logicalDriver ? undefined : providerBadgeFor(provider.instanceId);
    const updateRequired = provider.updateRequiredModels?.length
      ? {
          driver: provider.driver,
          updateRequiredModels: provider.updateRequiredModels,
          ...(provider.versionAdvisory ? { versionAdvisory: provider.versionAdvisory } : {}),
        }
      : undefined;
    const preferences = modelPreferencesForProvider(config, provider);
    const hiddenModels = preferences.hiddenModels;
    const order = new Map(preferences.modelOrder.map((slug, index) => [slug, index]));
    const models = provider.models.filter(
      (model) => includeHidden || model.isCustom || !hiddenModels.has(model.slug),
    );
    if (order.size > 0)
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      const shortName = resolveModelShortName(model, provider.driver);
      options.set(key, {
        key,
        label: model.name,
        ...(shortName ? { shortName } : {}),
        subtitle: model.subProvider ?? "",
        providerKey: logicalInstanceId,
        providerLabel,
        providerDriver: provider.driver,
        ...(providerBadge ? { providerBadge } : {}),
        ...(provider.supportedRuntimeModes === undefined
          ? {}
          : { supportedRuntimeModes: provider.supportedRuntimeModes }),
        ...(provider.iconUrl ? { providerIconUrl: provider.iconUrl } : {}),
        isHidden: !model.isCustom && hiddenModels.has(model.slug),
        canHide: !model.isCustom,
        isDefault: model.isDefault === true,
        isLegacy: model.isLegacy === true,
        ...(updateRequired ? { providerUpdateRequired: updateRequired } : {}),
        ...(provider.subProviders?.length ? { providerSubProviders: provider.subProviders } : {}),
        capabilities: model.capabilities,
        selection: normalizeSelectionOptions(
          {
            instanceId: provider.instanceId,
            model: model.slug,
          },
          model.capabilities,
        ),
      });
    }
  }

  const fallbackProvider = config?.providers.find(
    (entry) => entry.instanceId === fallbackModelSelection?.instanceId,
  );
  const savedSlug = fallbackModelSelection?.model;
  const fallbackModel =
    fallbackProvider?.models.find((model) => model.slug === savedSlug) ??
    (fallbackProvider && MULTI_ACCOUNT_DRIVERS.has(fallbackProvider.driver) && savedSlug
      ? fallbackProvider.models.find((model) => model.aliases?.includes(savedSlug))
      : undefined);
  if (
    fallbackModelSelection &&
    (providerInstanceId === undefined ||
      fallbackModelSelection.instanceId === providerInstanceId) &&
    (includeHidden ||
      !fallbackProvider ||
      !modelPreferencesForProvider(config, fallbackProvider).hiddenModels.has(
        fallbackModelSelection.model,
      ) ||
      fallbackModel?.isCustom)
  ) {
    const key = `${fallbackModelSelection.instanceId}:${fallbackModelSelection.model}`;
    const existing =
      options.get(key) ??
      (fallbackModel
        ? options.get(`${fallbackModelSelection.instanceId}:${fallbackModel.slug}`)
        : undefined);
    if (existing) {
      options.set(key, {
        ...existing,
        key,
        selection:
          existing.providerDriver === "antigravity"
            ? fallbackModelSelection
            : normalizeSelectionOptions(fallbackModelSelection, existing.capabilities),
      });
    } else {
      const provider = fallbackProvider;
      const instanceConfig = config?.settings?.providerInstances[fallbackModelSelection.instanceId];
      const model = fallbackModel;
      const providerDriver =
        provider?.driver ?? instanceConfig?.driver ?? fallbackModelSelection.instanceId;
      const logicalDriver = logicalAccountDriver(providerDriver);
      const providerKey = logicalDriver
        ? defaultInstanceIdForDriver(logicalDriver)
        : fallbackModelSelection.instanceId;
      // A saved model can outlive its account's catalog. If a sibling offers it, only that
      // sibling can be chosen for a new turn. Keep the saved account visible in the row.
      const siblingOffersModel =
        logicalDriver !== null &&
        config?.providers.some(
          (sibling) =>
            sibling.driver === logicalDriver &&
            sibling.instanceId !== fallbackModelSelection.instanceId &&
            sibling.models.some(
              (candidate) =>
                (candidate.slug === fallbackModelSelection.model ||
                  candidate.aliases?.includes(fallbackModelSelection.model)) &&
                options.has(`${sibling.instanceId}:${candidate.slug}`),
            ),
        );
      const providerLabel = providerDisplayLabel({
        driver: providerDriver,
        displayName: provider?.displayName ?? instanceConfig?.displayName,
        instanceId: fallbackModelSelection.instanceId,
      });
      const shortName = model
        ? resolveModelShortName(model, isProviderDriverKind(providerDriver) ? providerDriver : null)
        : undefined;
      options.set(key, {
        key,
        label: model?.name ?? fallbackModelSelection.model,
        ...(shortName ? { shortName } : {}),
        subtitle: model?.subProvider ?? "",
        providerKey,
        providerLabel,
        providerDriver,
        providerBadge: providerBadgeFor(fallbackModelSelection.instanceId),
        isDefault: false,
        isLegacy: model?.isLegacy === true,
        ...(siblingOffersModel ||
        isModelSelectionUnavailable(config, fallbackModelSelection, projectId) ||
        (provider !== undefined && !isProviderEnabledForProject(config, provider, projectId)) ||
        provider?.updateRequiredModels?.some((gated) => gated.slug === fallbackModelSelection.model)
          ? { isUnavailable: true }
          : {}),
        capabilities: model?.capabilities ?? null,
        selection: fallbackModelSelection,
      });
    }
  }

  return mergeLogicalAccountOptions(
    [...options.values()],
    config,
    fallbackModelSelection,
    projectId,
    (config?.providers ?? []).filter(matchesLockedProvider),
  );
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<
    string,
    {
      providerLabel: string;
      models: ModelOption[];
      updateRequired: ProviderUpdateRequired | undefined;
      subProviders: ModelOption["providerSubProviders"];
    }
  >();
  for (const option of options) {
    const existing = groups.get(option.providerKey);
    if (existing) {
      existing.models.push(option);
      existing.updateRequired ??= option.providerUpdateRequired;
      existing.subProviders ??= option.providerSubProviders;
    } else {
      groups.set(option.providerKey, {
        providerLabel: option.providerLabel,
        models: [option],
        updateRequired: option.providerUpdateRequired,
        subProviders: option.providerSubProviders,
      });
    }
  }

  return [...groups.entries()].map(([providerKey, group]) => ({
    providerKey,
    providerLabel: group.providerLabel,
    models: group.models,
    ...(group.updateRequired ? { updateRequired: group.updateRequired } : {}),
    ...(group.subProviders ? { subProviders: group.subProviders } : {}),
  }));
}
