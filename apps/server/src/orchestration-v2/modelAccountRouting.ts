import {
  defaultInstanceIdForDriver,
  isAccountPoolEnabled,
  isProviderAvailable,
  modelAccountRoute,
  multiAccountDriverOf,
  resolveProjectProviderInstanceEnabled,
  routePinnedModelAccount,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import {
  accountPoolDescriptor,
  accountQuotaScope,
  providerOffersModel,
  rankPoolAccounts,
  shareScopeCooldowns,
  shareScopeUsage,
} from "@t3tools/shared/accountPooling";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { DEFAULT_ACCOUNT_COOLDOWN_MS } from "./ModelAccountPool.ts";

// Selections naming this environment's instances. A remote task's selection names another
// environment's instances, so it is left alone.
type RoutedCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    readonly type:
      | "thread.create"
      | "thread.model-selection.set"
      | "message.dispatch"
      | "queued-run.edit"
      | "delegated_task.request"
      | "provider.switch";
  }
>;

const ROUTED_COMMAND_TYPES: ReadonlySet<OrchestrationV2ServerCommand["type"]> = new Set<
  RoutedCommand["type"]
>([
  "thread.create",
  "thread.model-selection.set",
  "message.dispatch",
  "queued-run.edit",
  "delegated_task.request",
  "provider.switch",
]);

const isRoutedCommand = (command: OrchestrationV2ServerCommand): command is RoutedCommand =>
  ROUTED_COMMAND_TYPES.has(command.type);

export type ModelAccountRoutingSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides" | "modelAccounts"
> &
  Partial<Pick<ServerSettings, "accountPools">>;
type RoutingSettings = ModelAccountRoutingSettings;

/** The thread's account binding: the instance its selection names, recorded with the thread. */
export interface ModelAccountThread {
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly parentThreadId: ThreadId | null;
  /** The account whose usage limit failed the thread's latest run, while that still holds. */
  readonly limitedInstanceId: ProviderInstanceId | null;
}

export interface ModelAccountPoolState {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly cooldowns: ReadonlyMap<ProviderInstanceId, number>;
  /** Threads just placed on each quota scope, so simultaneous starts spread out. */
  readonly reservations?: ReadonlyMap<string, number>;
}

export interface ModelAccountRoutingContext<E, R> {
  readonly thread: (threadId: ThreadId) => Effect.Effect<ModelAccountThread | null, E, R>;
  /** Null without provider snapshots: threads keep their account and new ones the picked one. */
  readonly pool: Effect.Effect<ModelAccountPoolState | null, never, R>;
  readonly nowMs: number;
}

export interface ModelAccountSwitch {
  readonly threadId: ThreadId;
  readonly from: ProviderInstanceId;
  readonly to: ProviderInstanceId;
  /** `usage_limit` when the old account ran out; otherwise it was signed out or turned off. */
  readonly reason: ModelAccountSwitchReason;
}

export type ModelAccountSwitchReason = "usage_limit" | "unavailable";

export interface RoutedModelAccountCommand {
  readonly command: OrchestrationV2ServerCommand;
  /** Set when the thread left its account because that account hit its limit. */
  readonly switched: ModelAccountSwitch | null;
}

export class ModelAccountNoUsableAccountError extends Schema.TaggedError<ModelAccountNoUsableAccountError>()(
  "ModelAccountNoUsableAccountError",
  { driver: Schema.String, model: Schema.String },
) {
  override get message(): string {
    return `No verified ${this.driver} account can run ${this.model}.`;
  }
}

function knownModelAccount(
  providers: ReadonlyArray<ServerProvider>,
  driver: ProviderDriverKind,
  model: string,
) {
  const isKnown = providers.some(
    (provider) => provider.driver === driver && providerOffersModel(provider, model),
  );
  return (provider: ServerProvider) =>
    !isKnown ||
    provider.status !== "ready" ||
    provider.modelsRetained === true ||
    providerOffersModel(provider, model);
}

/** Mirrors the web picker: retained catalogs stay runnable, but unchecked accounts do not. */
const pickerReadyAccount = (provider: ServerProvider): boolean => {
  if (!provider.enabled || !isProviderAvailable(provider)) return false;
  if (provider.status === "ready") return true;
  const usableSubProviders = new Set(
    provider.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  if (
    provider.status === "warning" &&
    provider.models.some(
      (model) => model.subProvider !== undefined && usableSubProviders.has(model.subProvider),
    )
  ) {
    return true;
  }
  if (provider.subProviders !== undefined) return false;
  if (provider.modelsRetained === true) return true;
  return (
    provider.status === "warning" &&
    provider.installed &&
    provider.auth.status === "authenticated" &&
    provider.models.length > 0
  );
};

/**
 * The accounts that can take a turn with the model now, best first. Instances of one physical
 * login share its usage and cooldown, and an account whose allowance the adapter cannot verify
 * never joins.
 */
function usableModelAccounts(input: {
  readonly settings: RoutingSettings;
  readonly projectId: ProjectId | null;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly pool: ModelAccountPoolState;
  readonly nowMs: number;
  readonly preferred: ProviderInstanceId;
  readonly exclude?: ProviderInstanceId | null;
}): ReadonlyArray<ServerProvider> {
  const providers = shareScopeUsage(
    input.pool.providers.filter((provider) => provider.driver === input.driver),
  );
  const cooldowns = shareScopeCooldowns(providers, input.pool.cooldowns);
  const excluded = providers.find((provider) => provider.instanceId === input.exclude);
  const excludedScope = excluded === undefined ? undefined : accountQuotaScope(excluded);
  const isCompatible = knownModelAccount(providers, input.driver, input.model);
  const usable = providers.filter(
    (provider) =>
      provider.instanceId !== input.exclude &&
      (excludedScope === undefined || accountQuotaScope(provider) !== excludedScope) &&
      accountQuotaScope(provider) !== undefined &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      pickerReadyAccount(provider) &&
      resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId) &&
      (cooldowns.get(provider.instanceId) ?? 0) <= input.nowMs &&
      (providerOffersModel(provider, input.model) ||
        (provider.instanceId === input.preferred && isCompatible(provider))) &&
      exhaustedUsageWindow(provider, input.nowMs, input.model) === undefined,
  );
  return rankPoolAccounts({
    accounts: usable,
    model: input.model,
    nowMs: input.nowMs,
    preferred: input.preferred,
    ...(input.pool.reservations ? { reservations: input.pool.reservations } : {}),
  });
}

/**
 * Picks the account for a turn of a model that bills from all accounts. A bound thread stays on
 * its account until that account cannot run the model, then moves to the one with most headroom.
 */
export function pickModelAccount(input: {
  readonly settings: RoutingSettings;
  readonly projectId: ProjectId | null;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly requested: ProviderInstanceId;
  readonly bound: ProviderInstanceId | null;
  /** The binding is the parent's, so leaving it starts a fresh session rather than moving one. */
  readonly inherited?: boolean;
  readonly limited: ProviderInstanceId | null;
  readonly pool: ModelAccountPoolState | null;
  readonly nowMs: number;
}): {
  readonly instanceId: ProviderInstanceId;
  readonly switchedFrom: ProviderInstanceId | null;
  readonly reason: ModelAccountSwitchReason;
} {
  const stay = {
    instanceId: input.bound ?? input.requested,
    switchedFrom: null,
    reason: "unavailable" as const,
  };
  if (input.pool === null) return stay;
  // An account the adapter cannot verify (an API key, a custom endpoint, managed sharing) bills
  // somewhere pooling cannot compare. A thread or child already anchored there stays, but a new
  // logical pick is only a starting preference: verified accounts beat it for placement.
  const anchor = input.pool.providers.find((provider) => provider.instanceId === stay.instanceId);
  if (
    input.bound !== null &&
    accountPoolDescriptor(input.driver)?.requiresPlacementVerification === true &&
    (anchor === undefined || accountQuotaScope(anchor) === undefined)
  ) {
    return stay;
  }
  const usable = usableModelAccounts({
    settings: input.settings,
    projectId: input.projectId,
    driver: input.driver,
    model: input.model,
    pool: input.pool,
    nowMs: input.nowMs,
    preferred: input.bound ?? input.requested,
    exclude: input.limited,
  });
  if (input.bound === null)
    return { ...stay, instanceId: usable[0]?.instanceId ?? input.requested };
  const compatible =
    anchor === undefined ||
    knownModelAccount(input.pool.providers, input.driver, input.model)(anchor);
  if (accountPoolDescriptor(input.driver)?.automaticFailover !== true && !input.inherited) {
    return stay;
  }
  if (usable.some((provider) => provider.instanceId === input.bound)) return stay;
  const next = usable[0];
  if (next === undefined) return stay;
  const accounts = shareScopeUsage(
    input.pool.providers.filter((provider) => provider.driver === input.driver),
  );
  const bound = accounts.find((provider) => provider.instanceId === input.bound);
  const limited =
    input.limited === input.bound ||
    (shareScopeCooldowns(accounts, input.pool.cooldowns).get(input.bound) ?? 0) > input.nowMs ||
    exhaustedUsageWindow(bound, input.nowMs, input.model) !== undefined;
  // A snapshot still checking (or not installed yet) says nothing about the account, so only a
  // definite signal moves the thread; otherwise a restart could shuffle bound threads.
  const unusable =
    !compatible ||
    bound?.enabled === false ||
    bound?.auth.status === "unauthenticated" ||
    !resolveProjectProviderInstanceEnabled(input.settings, input.projectId, input.bound);
  if (!limited && !unusable) return stay;
  return {
    instanceId: next.instanceId,
    switchedFrom: input.bound,
    reason: limited ? "usage_limit" : "unavailable",
  };
}

/**
 * The account whose usage limit failed a thread's latest run, until its reset: the thread is not
 * sent back there. A limit without a reset time holds for the default cooldown.
 */
export function limitedAccountOf(
  shell: Pick<
    OrchestrationV2ThreadShell,
    | "status"
    | "lastErrorClass"
    | "usageLimitResetAt"
    | "latestRunCompletedAt"
    | "providerInstanceId"
  >,
  nowMs: number,
): ProviderInstanceId | null {
  if (shell.status !== "failed" || shell.lastErrorClass !== "usage_limit") return null;
  const resetMs = shell.usageLimitResetAt ? Date.parse(shell.usageLimitResetAt) : Number.NaN;
  const untilMs = Number.isFinite(resetMs)
    ? resetMs
    : shell.latestRunCompletedAt
      ? DateTime.toEpochMillis(shell.latestRunCompletedAt) + DEFAULT_ACCOUNT_COOLDOWN_MS
      : nowMs + DEFAULT_ACCOUNT_COOLDOWN_MS;
  return untilMs > nowMs ? shell.providerInstanceId : null;
}

const sameDriverInstance = (
  settings: RoutingSettings,
  driver: ProviderDriverKind,
  selection: ModelSelection | undefined,
) =>
  selection !== undefined && multiAccountDriverOf(settings, selection.instanceId) === driver
    ? selection.instanceId
    : null;

// A user's account pick, a provider switch, and an imported native thread name the account that
// must run the command.
const namesAccount = (command: RoutedCommand) =>
  command.type === "provider.switch" ||
  ("explicitAccount" in command && command.explicitAccount === true) ||
  (command.type === "thread.create" && command.importedNativeThread !== undefined);

/**
 * Picks the account that runs a command's model before the command is decided, so later turns,
 * resumes, and queued runs follow the recorded instance. Precedence: an explicit pick, a model
 * pin (even with pooling off), the thread's binding, its parent's, then measured headroom. A
 * driver that cannot move a thread's session keeps a bound thread on its account over a pin.
 */
export const routeCommandModelAccount = Effect.fn("modelAccountRouting.route")(function* <E, R>(
  settings: RoutingSettings,
  command: OrchestrationV2ServerCommand,
  context: ModelAccountRoutingContext<E, R>,
): Effect.fn.Return<RoutedModelAccountCommand, E | ModelAccountNoUsableAccountError, R> {
  const unchanged = { command, switched: null };
  if (!isRoutedCommand(command) || command.modelSelection === undefined) return unchanged;
  const requested = command.modelSelection;
  const driver = multiAccountDriverOf(settings, requested.instanceId);
  if (driver === undefined) return unchanged;
  const noAccount = () => new ModelAccountNoUsableAccountError({ driver, model: requested.model });
  const pool = yield* context.pool;
  const providers = pool?.providers ?? [];
  const compatible = knownModelAccount(providers, driver, requested.model);
  const canUse = (instanceId: ProviderInstanceId) => {
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    return provider === undefined || compatible(provider);
  };
  if (namesAccount(command)) {
    if (
      "explicitAccount" in command &&
      command.explicitAccount === true &&
      !canUse(requested.instanceId)
    ) {
      return yield* noAccount();
    }
    return unchanged;
  }
  const own =
    command.type === "thread.create" || command.type === "delegated_task.request"
      ? null
      : yield* context.thread(command.threadId);
  const parentId =
    command.type === "delegated_task.request" ? command.parentThreadId : own?.parentThreadId;
  const parent =
    parentId === null || parentId === undefined ? null : yield* context.thread(parentId);
  const projectId =
    command.type === "thread.create" ? command.projectId : ((own ?? parent)?.projectId ?? null);
  const routed = (modelSelection: ModelSelection, switched: ModelAccountSwitch | null) =>
    modelSelection.instanceId === requested.instanceId && switched === null
      ? unchanged
      : { command: { ...command, modelSelection }, switched };
  const ownBinding = sameDriverInstance(settings, driver, own?.modelSelection);
  const keepsBinding =
    ownBinding !== null && accountPoolDescriptor(driver)?.automaticFailover !== true;
  const pin = modelAccountRoute(settings, driver, requested.model, projectId);
  if (!keepsBinding && pin !== undefined && canUse(pin)) {
    return routed(routePinnedModelAccount(settings, projectId, requested), null);
  }
  const bound = ownBinding ?? sameDriverInstance(settings, driver, parent?.modelSelection);
  // `false` is wire provenance for a logical provider row. Unlike an omitted legacy selection,
  // it is never permission to execute the concrete default account that shares the logical id.
  const strictLogical =
    "explicitAccount" in command &&
    command.explicitAccount === false &&
    requested.instanceId === defaultInstanceIdForDriver(driver);
  const pooling = isAccountPoolEnabled(settings, driver);
  if (strictLogical && keepsBinding && !canUse(ownBinding)) return yield* noAccount();
  if (strictLogical && !pooling && bound !== null && canUse(bound)) {
    return routed({ ...requested, instanceId: bound }, null);
  }
  if (strictLogical && (bound === null || !pooling)) {
    const usable =
      pool === null
        ? []
        : usableModelAccounts({
            settings,
            projectId,
            driver,
            model: requested.model,
            pool,
            nowMs: context.nowMs,
            preferred: requested.instanceId,
          });
    const resolved = pooling
      ? usable[0]
      : (usable.find((provider) => provider.instanceId === requested.instanceId) ?? usable[0]);
    if (resolved === undefined) return yield* noAccount();
    return routed({ ...requested, instanceId: resolved.instanceId }, null);
  }
  if (!pooling) return unchanged;
  const pick = pickModelAccount({
    settings,
    projectId,
    driver,
    model: requested.model,
    requested: requested.instanceId,
    bound,
    inherited: ownBinding === null && bound !== null,
    limited: ownBinding === null ? null : (own?.limitedInstanceId ?? null),
    pool,
    nowMs: context.nowMs,
  });
  if (strictLogical && !canUse(pick.instanceId)) return yield* noAccount();
  const threadId = command.type === "delegated_task.request" ? null : command.threadId;
  return routed(
    { ...requested, instanceId: pick.instanceId },
    pick.switchedFrom === null || threadId === null
      ? null
      : { threadId, from: pick.switchedFrom, to: pick.instanceId, reason: pick.reason },
  );
});
