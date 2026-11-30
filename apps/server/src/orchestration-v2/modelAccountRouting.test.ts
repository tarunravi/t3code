import {
  BotId,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2ServerCommand,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  limitedAccountOf,
  routeCommandModelAccount,
  type ModelAccountPoolState,
  type ModelAccountThread,
} from "./modelAccountRouting.ts";

const antigravity = ProviderDriverKind.make("antigravity");
const cursor = ProviderDriverKind.make("cursor");
const accountA = ProviderInstanceId.make("antigravity");
const accountB = ProviderInstanceId.make("antigravity_work");
const accountC = ProviderInstanceId.make("antigravity_side");
const cursorA = ProviderInstanceId.make("cursor");
const cursorB = ProviderInstanceId.make("cursor_work");
const projectId = ProjectId.make("project-1");
const commandId = CommandId.make("command-1");
const threadId = ThreadId.make("thread-1");
const parentId = ThreadId.make("thread-parent");
const nowMs = Date.parse("2026-11-30T12:00:00.000Z");
const model = "gemini-4-hydrogen";

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [accountA]: { driver: antigravity, enabled: true },
    [accountB]: { driver: antigravity, enabled: true },
    [accountC]: { driver: antigravity, enabled: true },
    [cursorA]: { driver: cursor, enabled: true },
    [cursorB]: { driver: cursor, enabled: true },
  },
};
const pinned = { ...settings, modelAccounts: { [antigravity]: { [model]: accountB } } };

const account = (
  instanceId: ProviderInstanceId,
  usedPercent: number,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId,
  driver: instanceId.startsWith("cursor") ? cursor : antigravity,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-30T11:00:00.000Z",
  models: [
    { slug: model, name: "Hydrogen", isCustom: false, capabilities: null },
    { slug: "composer-2", name: "Composer", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-11-30T11:00:00.000Z",
    windows: [
      {
        id: instanceId.startsWith("cursor") ? "autoPercentUsed" : "gemini-weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent,
        resetsAt: "2026-12-03T00:00:00.000Z",
      } satisfies ServerProviderUsageWindow,
    ],
  },
  ...overrides,
});

const pool = (
  providers: ReadonlyArray<ServerProvider>,
  cooldowns: ReadonlyMap<ProviderInstanceId, number> = new Map(),
): ModelAccountPoolState => ({ providers, cooldowns });

const thread = (
  instanceId: ProviderInstanceId,
  overrides: Partial<ModelAccountThread> = {},
): ModelAccountThread => ({
  projectId,
  modelSelection: { instanceId, model },
  parentThreadId: null,
  limitedInstanceId: null,
  ...overrides,
});

const route = (input: {
  readonly command: OrchestrationV2ServerCommand;
  readonly threads?: Readonly<Record<string, ModelAccountThread>>;
  readonly pool?: ModelAccountPoolState | null;
  readonly settings?: typeof settings;
}) =>
  routeCommandModelAccount(input.settings ?? settings, input.command, {
    nowMs,
    thread: (id) => Effect.succeed(input.threads?.[id] ?? null),
    pool: Effect.succeed(input.pool === undefined ? null : input.pool),
  });

const create = (selection: ModelSelection): OrchestrationV2ServerCommand => ({
  type: "thread.create",
  commandId,
  threadId,
  projectId,
  title: "Accounts",
  modelSelection: selection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
});

const turn = (selection: ModelSelection, id = threadId): OrchestrationV2ServerCommand => ({
  type: "thread.model-selection.set",
  commandId,
  threadId: id,
  modelSelection: selection,
});

const selectionOf = (command: OrchestrationV2ServerCommand) =>
  "modelSelection" in command ? command.modelSelection : undefined;

describe("routeCommandModelAccount", () => {
  it.effect("starts a new thread on the account with the most headroom", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        command: create({ instanceId: accountA, model }),
        pool: pool([account(accountA, 80), account(accountB, 20), account(accountC, 50)]),
      });
      expect(selectionOf(routed.command)).toEqual({ instanceId: accountB, model });
      expect(routed.switched).toBeNull();
    }),
  );

  it.effect("skips exhausted, signed-out, cooling, and project-disabled accounts", () =>
    Effect.gen(function* () {
      const cooling = ProviderInstanceId.make("antigravity_cool");
      const spare = ProviderInstanceId.make("antigravity_spare");
      const project = {
        ...settings,
        providerInstances: {
          ...settings.providerInstances,
          [cooling]: { driver: antigravity, enabled: true },
          [spare]: { driver: antigravity, enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [accountC]: { enabled: false } } },
        },
      };
      const routed = yield* route({
        settings: project,
        command: create({ instanceId: accountA, model }),
        pool: pool(
          [
            account(accountA, 100),
            account(accountB, 0, { auth: { status: "unauthenticated" } }),
            account(accountC, 0),
            account(cooling, 0),
            account(spare, 60),
          ],
          new Map([[cooling, nowMs + 60_000]]),
        ),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(spare);
    }),
  );

  it.effect("keeps the picked account when usage is equal or unknown", () =>
    Effect.gen(function* () {
      const command = create({ instanceId: accountC, model });
      const routed = yield* route({
        command,
        pool: pool([account(accountA, 0), account(accountB, 0), account(accountC, 0)]),
      });
      expect(routed.command).toBe(command);
      expect((yield* route({ command })).command).toBe(command);
    }),
  );

  it.effect("keeps a thread on its account across turns, whatever account the turn names", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountC) },
        pool: pool([account(accountA, 0), account(accountB, 0), account(accountC, 70)]),
      });
      expect(selectionOf(routed.command)).toEqual({ instanceId: accountC, model });
      expect(routed.switched).toBeNull();
      // After a restart the pool may be empty; the recorded account still holds.
      const restarted = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountC) },
      });
      expect(selectionOf(restarted.command)?.instanceId).toBe(accountC);
    }),
  );

  it.effect("fails over when the bound account hit a 429 or ran out, and says so", () =>
    Effect.gen(function* () {
      const providers = [account(accountA, 10), account(accountB, 40), account(accountC, 30)];
      const limited = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA, { limitedInstanceId: accountA }) },
        pool: pool(providers),
      });
      expect(selectionOf(limited.command)?.instanceId).toBe(accountC);
      expect(limited.switched).toEqual({
        threadId,
        from: accountA,
        to: accountC,
        reason: "usage_limit",
      });

      const exhausted = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA) },
        pool: pool([account(accountA, 100), account(accountB, 40)]),
      });
      expect(exhausted.switched).toMatchObject({ to: accountB, reason: "usage_limit" });

      const signedOut = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA) },
        pool: pool([
          account(accountA, 0, { auth: { status: "unauthenticated" } }),
          account(accountB, 40),
        ]),
      });
      expect(signedOut.switched).toMatchObject({ to: accountB, reason: "unavailable" });
    }),
  );

  it.effect("keeps a bound account that is still checking while another is ready", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA) },
        pool: pool([
          account(accountA, 0, {
            installed: false,
            status: "warning",
            auth: { status: "unknown" },
            models: [],
          }),
          account(accountB, 0),
        ]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountA);
      expect(routed.switched).toBeNull();
    }),
  );

  it.effect("stays on a limited account when no other account can run the model", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA, { limitedInstanceId: accountA }) },
        pool: pool([account(accountA, 10), account(accountB, 100)]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountA);
      expect(routed.switched).toBeNull();
    }),
  );

  it.effect("starts a delegated task and a subagent on the parent's account", () =>
    Effect.gen(function* () {
      const threads = { [parentId]: thread(accountC) };
      const providers = pool([account(accountA, 0), account(accountB, 0), account(accountC, 90)]);
      const delegated = yield* route({
        command: {
          type: "delegated_task.request",
          commandId,
          parentThreadId: parentId,
          parentRunId: RunId.make("run-parent"),
          parentNodeId: NodeId.make("node-parent"),
          task: "Look into it",
          modelSelection: { instanceId: accountA, model },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "server",
        },
        threads,
        pool: providers,
      });
      expect(selectionOf(delegated.command)?.instanceId).toBe(accountC);

      const childId = ThreadId.make("thread-child");
      const child = yield* route({
        command: turn({ instanceId: accountA, model }, childId),
        threads: {
          ...threads,
          [childId]: {
            ...thread(cursorA),
            modelSelection: { instanceId: cursorA, model: "composer-2" },
            parentThreadId: parentId,
          },
        },
        pool: providers,
      });
      expect(selectionOf(child.command)?.instanceId).toBe(accountC);
    }),
  );

  it.effect("runs a pinned model on its account as-is, without failover", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        settings: pinned,
        command: turn({ instanceId: accountA, model }),
        threads: { [threadId]: thread(accountA, { limitedInstanceId: accountB }) },
        pool: pool([account(accountA, 0), account(accountB, 100)]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountB);
      expect(routed.switched).toBeNull();
    }),
  );

  it.effect("routes a model pinned to a removed or disabled account by headroom", () =>
    Effect.gen(function* () {
      for (const stale of [
        {
          ...pinned,
          modelAccounts: {
            [antigravity]: { [model]: ProviderInstanceId.make("antigravity_gone") },
          },
        },
        {
          ...pinned,
          providerInstances: {
            ...settings.providerInstances,
            [accountB]: { driver: antigravity, enabled: false },
          },
        },
      ]) {
        const routed = yield* route({
          settings: stale,
          command: turn({ instanceId: accountA, model }),
          threads: { [threadId]: thread(accountA, { limitedInstanceId: accountA }) },
          pool: pool([account(accountA, 10), account(accountB, 50), account(accountC, 30)]),
        });
        expect(routed.switched).toMatchObject({ from: accountA, to: accountC });
      }
    }),
  );

  it.effect("pools Cursor accounts the same way", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        command: create({ instanceId: cursorA, model: "composer-2" }),
        pool: pool([account(cursorA, 90), account(cursorB, 10), account(accountA, 0)]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(cursorB);
    }),
  );

  it.effect("keeps a bot thread on its single-account preferred model", () =>
    Effect.gen(function* () {
      const grok = { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" };
      const providers = pool([account(accountA, 0), account(accountB, 0)]);
      const botCreate = {
        ...create(grok),
        managedByBotId: BotId.make("bot-kai"),
      } as OrchestrationV2ServerCommand;
      const created = yield* route({ command: botCreate, pool: providers });
      expect(selectionOf(created.command)).toEqual(grok);
      // A bot thread that ran on an Antigravity account keeps the preferred model it switches to.
      const switched = yield* route({
        command: turn(grok),
        threads: { [threadId]: thread(accountA) },
        pool: providers,
      });
      expect(selectionOf(switched.command)).toEqual(grok);
      expect(switched.switched).toBeNull();
    }),
  );

  it.effect("leaves single-account drivers and commands without a selection unchanged", () =>
    Effect.gen(function* () {
      const codex = turn({ instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2" });
      expect((yield* route({ command: codex, pool: pool([]) })).command).toBe(codex);
      const stop = { type: "thread.stop", commandId, threadId } as const;
      expect((yield* route({ command: stop })).command).toBe(stop);
      // A task for a linked environment names that environment's instances.
      const remote = {
        type: "delegated_task.remote.request",
        modelSelection: { instanceId: accountA, model },
      } as unknown as OrchestrationV2ServerCommand;
      expect((yield* route({ command: remote })).command).toBe(remote);
    }),
  );
});

describe("limitedAccountOf", () => {
  const failed = {
    status: "failed" as const,
    lastErrorClass: "usage_limit" as const,
    usageLimitResetAt: "2026-11-30T13:00:00.000Z",
    latestRunCompletedAt: DateTime.makeUnsafe(nowMs - 60_000),
    providerInstanceId: accountA,
  };

  it("holds the account that failed the latest run until its reset", () => {
    expect(limitedAccountOf(failed, nowMs)).toBe(accountA);
    expect(limitedAccountOf(failed, Date.parse("2026-11-30T13:00:01.000Z"))).toBeNull();
    expect(limitedAccountOf({ ...failed, lastErrorClass: "provider_error" }, nowMs)).toBeNull();
    expect(limitedAccountOf({ ...failed, status: "idle" }, nowMs)).toBeNull();
  });

  it("holds a limit without a reset time for the default cooldown", () => {
    const noReset = { ...failed, usageLimitResetAt: null };
    expect(limitedAccountOf(noReset, nowMs)).toBe(accountA);
    expect(limitedAccountOf(noReset, nowMs + 10 * 60_000)).toBeNull();
  });
});
