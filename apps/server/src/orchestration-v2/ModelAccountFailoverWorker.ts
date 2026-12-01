import {
  CommandId,
  isAccountPoolEnabled,
  MessageId,
  modelAccountRoute,
  multiAccountDriverOf,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { DEFAULT_ACCOUNT_COOLDOWN_MS, ModelAccountPool } from "./ModelAccountPool.ts";
import {
  limitedAccountOf,
  pickModelAccount,
  type ModelAccountPoolState,
  type ModelAccountRoutingSettings,
} from "./modelAccountRouting.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/**
 * The continuation that moves a thread off the account whose usage limit failed its latest run,
 * or null when it stays: its model is pinned to that account, or no other account can run it.
 * Routing sees the failed run and picks the account, so this only asks for the next turn.
 */
export function modelAccountFailoverCommand(input: {
  readonly shell: Pick<
    OrchestrationV2ThreadShell,
    | "id"
    | "projectId"
    | "providerInstanceId"
    | "modelSelection"
    | "latestRunId"
    | "archivedAt"
    | "settledOverride"
    | "pendingRuntimeRequest"
    | "status"
    | "lastErrorClass"
    | "usageLimitResetAt"
    | "latestRunCompletedAt"
  >;
  readonly settings: ModelAccountRoutingSettings;
  readonly pool: ModelAccountPoolState;
  readonly nowMs: number;
}): OrchestrationV2Command | null {
  const { shell, settings } = input;
  const limited = limitedAccountOf(shell, input.nowMs);
  const driver = multiAccountDriverOf(settings, shell.providerInstanceId);
  if (
    limited === null ||
    driver === undefined ||
    !isAccountPoolEnabled(settings, driver) ||
    shell.latestRunId === null ||
    shell.archivedAt !== null ||
    shell.settledOverride === "settled" ||
    shell.pendingRuntimeRequest !== null ||
    modelAccountRoute(settings, driver, shell.modelSelection.model, shell.projectId) !== undefined
  ) {
    return null;
  }
  const pick = pickModelAccount({
    settings,
    projectId: shell.projectId,
    driver,
    model: shell.modelSelection.model,
    requested: shell.providerInstanceId,
    bound: shell.providerInstanceId,
    limited,
    pool: input.pool,
    nowMs: input.nowMs,
  });
  if (pick.switchedFrom === null) return null;
  const identity = `account-failover:${shell.id}:${shell.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId: shell.id,
    manualContinuationOfRunId: shell.latestRunId,
    text: "Continue where you left off.",
    attachments: [],
    modelSelection: shell.modelSelection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

/**
 * Fails a thread over to another account of its driver when its turn hits a usage limit, as a
 * 429 or 402 or a spent window, and the model bills from all accounts. The limited account is
 * skipped for new threads until its reset.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const settingsService = yield* ServerSettingsService.ServerSettingsService;
    const pool = yield* ModelAccountPool;

    const failOver = Effect.fn("ModelAccountFailoverWorker.failOver")(function* (
      threadId: OrchestrationV2ThreadShell["id"],
    ) {
      const shell = yield* projections.getThreadShell(threadId);
      if (shell === null || shell.lastErrorClass !== "usage_limit") return;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const resetMs = shell.usageLimitResetAt ? Date.parse(shell.usageLimitResetAt) : Number.NaN;
      yield* pool.coolDown(
        shell.providerInstanceId,
        Number.isFinite(resetMs) ? resetMs : nowMs + DEFAULT_ACCOUNT_COOLDOWN_MS,
      );
      const command = modelAccountFailoverCommand({
        shell,
        settings: yield* settingsService.getSettings,
        pool: {
          providers: yield* pool.providers,
          cooldowns: yield* pool.cooldowns,
          reservations: yield* pool.reservations,
        },
        nowMs,
      });
      if (command !== null) yield* threads.dispatch(command);
    });

    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "failed"
          ? failOver(event.threadId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.model-account-failover.failed", {
                  threadId: event.threadId,
                  cause,
                }),
              ),
            )
          : Effect.void,
      ),
    );
  }),
);
