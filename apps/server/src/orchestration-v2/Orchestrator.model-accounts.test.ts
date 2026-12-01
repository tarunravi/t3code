import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { accountQuotaScope } from "@t3tools/shared/accountPooling";
import { makeAccountReservations, ModelAccountPool } from "./ModelAccountPool.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const antigravity = ProviderDriverKind.make("antigravity");
const accountA = ProviderInstanceId.make("antigravity");
const accountB = ProviderInstanceId.make("antigravity_work");
const personalProject = ProjectId.make("project:model-accounts-personal");
const adapter = (instanceId: ProviderInstanceId) =>
  ({
    instanceId,
    driver: antigravity,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("No provider process needed for selection routing"),
  }) as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "model-accounts" },
    ProviderAdapterRegistry.layerFromAdapters([adapter(accountA), adapter(accountB)]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      serverSettings: {
        providerInstances: {
          [accountA]: { driver: antigravity, enabled: true },
          [accountB]: { driver: antigravity, enabled: true },
        },
        projectSettingsOverrides: {
          [personalProject]: { providerInstances: { [accountB]: { enabled: false } } },
        },
        modelAccounts: {
          [antigravity]: { "gemini-4-neon": accountA, "gemini-4-hydrogen": accountB },
        },
      },
    },
  ),
);

it.effect("records each mapped Antigravity model on the account that runs it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:model-accounts");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-model-accounts"),
      threadId,
      projectId: ProjectId.make("project:model-accounts"),
      title: "Model accounts",
      modelSelection: { instanceId: accountA, model: "gemini-4-hydrogen" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const created = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(created.thread.modelSelection, {
      instanceId: accountB,
      model: "gemini-4-hydrogen",
    });

    yield* orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("switch-model-accounts"),
      threadId,
      modelSelection: { instanceId: accountB, model: "gemini-4-neon" },
    });
    const switched = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(switched.thread.modelSelection, {
      instanceId: accountA,
      model: "gemini-4-neon",
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the picked account when the route's account is disabled for the project", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:model-accounts-personal");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-model-accounts-personal"),
      threadId,
      projectId: personalProject,
      title: "Model accounts",
      modelSelection: { instanceId: accountA, model: "gemini-4-hydrogen" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("switch-model-accounts-personal"),
      threadId,
      modelSelection: { instanceId: accountA, model: "gemini-4-hydrogen" },
    });
    const thread = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(thread.thread.modelSelection, {
      instanceId: accountA,
      model: "gemini-4-hydrogen",
    });
  }).pipe(Effect.provide(layerTest)),
);

const unpinned = "gemini-4-flash";
const snapshot = (instanceId: ProviderInstanceId, usedPercent: number): ServerProvider => ({
  instanceId,
  driver: antigravity,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-30T11:00:00.000Z",
  models: [{ slug: unpinned, name: "Flash", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-11-30T11:00:00.000Z",
    windows: [
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent,
        resetsAt: "2099-01-01T00:00:00.000Z",
      },
    ],
  },
});

const layerFakePool = (providers: Ref.Ref<ReadonlyArray<ServerProvider>>) =>
  Layer.effect(
    ModelAccountPool,
    Effect.map(makeAccountReservations, (reservations) =>
      ModelAccountPool.of({
        providers: Ref.get(providers),
        coolDown: () => Effect.void,
        cooldowns: Effect.succeed(new Map()),
        ...reservations,
        refreshUsage: () => Effect.void,
      }),
    ),
  );

const createCommand = (threadId: ThreadId, commandId: string) =>
  ({
    type: "thread.create",
    commandId: CommandId.make(commandId),
    threadId,
    projectId: ProjectId.make("project:model-accounts"),
    title: "Placement",
    modelSelection: { instanceId: accountA, model: unpinned },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  }) as const;

it.effect("counts each created thread once, never a replay or a refused create", () => {
  const providers = Ref.makeUnsafe<ReadonlyArray<ServerProvider>>([
    snapshot(accountA, 10),
    snapshot(accountB, 40),
  ]);
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const pool = yield* ModelAccountPool;
    const threadId = ThreadId.make("thread:model-accounts-replay");
    const scopeOfA = accountQuotaScope(snapshot(accountA, 10))!;
    yield* orchestrator.dispatch(createCommand(threadId, "create-replay"));
    assert.equal((yield* pool.reservations).get(scopeOfA), 1);
    const replay = yield* orchestrator.dispatch(createCommand(threadId, "create-replay"));
    assert.isTrue(replay.replayed);
    assert.equal((yield* pool.reservations).get(scopeOfA), 1);
    const refused = yield* Effect.exit(
      orchestrator.dispatch(createCommand(threadId, "create-replay-again")),
    );
    assert.isTrue(refused._tag === "Failure");
    assert.equal((yield* pool.reservations).get(scopeOfA), 1);
  }).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(layerFakePool(providers)))));
});

it.effect("spreads threads started together across accounts with close headroom", () => {
  const providers = Ref.makeUnsafe<ReadonlyArray<ServerProvider>>([
    snapshot(accountA, 10),
    snapshot(accountB, 12),
  ]);
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadIds = [1, 2].map((index) => ThreadId.make(`thread:model-accounts-spread-${index}`));
    yield* Effect.forEach(
      threadIds,
      (threadId) => orchestrator.dispatch(createCommand(threadId, `create-${threadId}`)),
      { concurrency: "unbounded" },
    );
    const placed = yield* Effect.forEach(threadIds, (threadId) =>
      projections
        .getThreadProjection(threadId)
        .pipe(Effect.map((projection) => projection.thread.modelSelection.instanceId)),
    );
    assert.sameMembers(placed, [accountA, accountB]);
  }).pipe(Effect.provide(layerTest.pipe(Layer.provide(layerFakePool(providers)))));
});

it.effect("moves a thread off a spent account and leaves a notice in the thread", () => {
  const providers = Ref.makeUnsafe<ReadonlyArray<ServerProvider>>([
    snapshot(accountA, 0),
    snapshot(accountB, 0),
  ]);
  const layerPool = layerFakePool(providers);
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:model-accounts-failover");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-model-accounts-failover"),
      threadId,
      projectId: ProjectId.make("project:model-accounts"),
      title: "Failover",
      modelSelection: { instanceId: accountA, model: unpinned },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-model-accounts-failover"),
      threadId,
      messageId: MessageId.make("message:model-accounts-failover"),
      text: "Hello",
      attachments: [],
      modelSelection: { instanceId: accountA, model: unpinned },
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    // The turn ends; the switch applies to the next one.
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-model-accounts-failover"),
      threadId,
    });
    yield* Ref.set(providers, [snapshot(accountA, 100), snapshot(accountB, 30)]);
    yield* orchestrator.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make("switch-model-accounts-failover"),
      threadId,
      modelSelection: { instanceId: accountA, model: unpinned },
    });
    const projection = yield* projections.getThreadProjection(threadId);
    assert.deepEqual(projection.thread.modelSelection, { instanceId: accountB, model: unpinned });
    const notice = projection.turnItems.find((item) => item.type === "system_notice");
    assert.equal(notice?.type === "system_notice" ? notice.title : undefined, "Switched account");
    assert.include(
      notice?.type === "system_notice" ? notice.message : "",
      "hit its usage limit, so this thread continues on antigravity_work",
    );
  }).pipe(Effect.provide(layerTest.pipe(Layer.provide(layerPool))));
});
