import {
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
import { exhaustedUsageWindow, modelUsagePercent } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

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

type RoutingSettings = Pick<
  ServerSettings,
  "providerInstances" | "projectSettingsOverrides" | "modelAccounts"
>;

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

/**
 * The accounts that can take a turn with the model now, most headroom first. A tie keeps the
 * preferred account, so equal or unknown usage never moves a thread.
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
  const usable = input.pool.providers.filter(
    (provider) =>
      provider.driver === input.driver &&
      provider.instanceId !== input.exclude &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      isProviderAvailable(provider) &&
      resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId) &&
      (input.pool.cooldowns.get(provider.instanceId) ?? 0) <= input.nowMs &&
      // An account that does not offer the model cannot run it; the picked one gets the benefit.
      (provider.instanceId === input.preferred ||
        provider.models.some(
          (model) => model.slug === input.model || model.aliases?.includes(input.model),
        )) &&
      exhaustedUsageWindow(provider, input.nowMs, input.model) === undefined,
  );
  const usage = new Map(
    usable.map((provider) => [
      provider.instanceId,
      modelUsagePercent(provider, input.nowMs, input.model),
    ]),
  );
  return usable.toSorted(
    (left, right) =>
      usage.get(left.instanceId)! - usage.get(right.instanceId)! ||
      Number(right.instanceId === input.preferred) - Number(left.instanceId === input.preferred),
  );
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
  if (usable.some((provider) => provider.instanceId === input.bound)) return stay;
  const next = usable[0];
  if (next === undefined) return stay;
  const bound = input.pool.providers.find((provider) => provider.instanceId === input.bound);
  const limited =
    input.limited === input.bound ||
    (input.pool.cooldowns.get(input.bound) ?? 0) > input.nowMs ||
    exhaustedUsageWindow(bound, input.nowMs, input.model) !== undefined;
  // A snapshot still checking (or not installed yet) says nothing about the account, so only a
  // definite signal moves the thread; otherwise a restart could shuffle bound threads.
  const unusable =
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

/**
 * Picks the account that runs a command's model before the command is decided, so the thread
 * records the instance that actually runs it and later turns, resumes, and queued runs follow it.
 * A model pinned to an account runs there. Otherwise the thread keeps the account it is bound to,
 * a child takes its parent's, and an unbound thread takes the account with most headroom.
 */
export const routeCommandModelAccount = Effect.fn("modelAccountRouting.route")(function* <E, R>(
  settings: RoutingSettings,
  command: OrchestrationV2ServerCommand,
  context: ModelAccountRoutingContext<E, R>,
): Effect.fn.Return<RoutedModelAccountCommand, E, R> {
  const unchanged = { command, switched: null };
  if (!isRoutedCommand(command) || command.modelSelection === undefined) return unchanged;
  const requested = command.modelSelection;
  const driver = multiAccountDriverOf(settings, requested.instanceId);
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
  if (driver === undefined) return unchanged;
  if (modelAccountRoute(settings, driver, requested.model, projectId) !== undefined) {
    return routed(routePinnedModelAccount(settings, projectId, requested), null);
  }
  const ownBinding = sameDriverInstance(settings, driver, own?.modelSelection);
  const bound = ownBinding ?? sameDriverInstance(settings, driver, parent?.modelSelection);
  const pick = pickModelAccount({
    settings,
    projectId,
    driver,
    model: requested.model,
    requested: requested.instanceId,
    bound,
    limited: ownBinding === null ? null : (own?.limitedInstanceId ?? null),
    pool: yield* context.pool,
    nowMs: context.nowMs,
  });
  const threadId = command.type === "delegated_task.request" ? null : command.threadId;
  return routed(
    { ...requested, instanceId: pick.instanceId },
    pick.switchedFrom === null || threadId === null
      ? null
      : { threadId, from: pick.switchedFrom, to: pick.instanceId, reason: pick.reason },
  );
});
