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
import { accountQuotaScope } from "@t3tools/shared/accountPooling";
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

const create = (
  selection: ModelSelection,
): Extract<OrchestrationV2ServerCommand, { type: "thread.create" }> => ({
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

const turn = (
  selection: ModelSelection,
  id = threadId,
): Extract<OrchestrationV2ServerCommand, { type: "thread.model-selection.set" }> => ({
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

  it.effect("does not place new work on an account the picker could not run", () =>
    Effect.gen(function* () {
      const unchecked = account(accountA, 0, {
        status: "warning",
        auth: { status: "unknown" },
        models: [],
      });
      const routed = yield* route({
        command: create({ instanceId: accountA, model }),
        pool: pool([unchecked, account(accountB, 90)]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountB);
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

  it.effect("moves a model pick away from an incompatible bound account or stale pin", () =>
    Effect.gen(function* () {
      const neon = "gemini-4-neon";
      const providers = pool([
        account(accountA, 10),
        account(accountB, 50, {
          models: [{ slug: neon, name: "Neon", isCustom: false, capabilities: null }],
        }),
        account(accountC, 0),
      ]);
      const withStalePin = { ...settings, modelAccounts: { [antigravity]: { [neon]: accountC } } };
      const routed = yield* route({
        command: turn({ instanceId: accountB, model: neon }),
        threads: { [threadId]: thread(accountA) },
        pool: providers,
        settings: withStalePin,
      });
      expect(selectionOf(routed.command)).toEqual({ instanceId: accountB, model: neon });
      expect(routed.switched).toMatchObject({ from: accountA, to: accountB });
      const logical = yield* route({
        command: { ...turn({ instanceId: accountA, model: neon }), explicitAccount: false },
        threads: { [threadId]: thread(accountA) },
        pool: providers,
        settings: withStalePin,
      });
      expect(logical && selectionOf(logical.command)).toEqual({
        instanceId: accountB,
        model: neon,
      });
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

  it.effect(
    "keeps model pins with pooling off, but neither places nor fails over by headroom",
    () =>
      Effect.gen(function* () {
        const unpooled = { ...pinned, accountPools: { [antigravity]: false } };
        const providers = pool([
          account(accountA, 90),
          account(accountB, 100),
          account(accountC, 0),
        ]);
        const pinnedTurn = yield* route({
          settings: unpooled,
          command: turn({ instanceId: accountA, model }),
          threads: { [threadId]: thread(accountA) },
          pool: providers,
        });
        expect(selectionOf(pinnedTurn.command)?.instanceId).toBe(accountB);
        const unpinnedCreate = create({ instanceId: accountA, model: "composer-2" });
        expect(
          (yield* route({ settings: unpooled, command: unpinnedCreate, pool: providers })).command,
        ).toBe(unpinnedCreate);
        const limitedTurn = turn({ instanceId: accountA, model: "composer-2" });
        const stays = yield* route({
          settings: unpooled,
          command: limitedTurn,
          threads: { [threadId]: thread(accountA, { limitedInstanceId: accountA }) },
          pool: providers,
        });
        expect(stays.command).toBe(limitedTurn);
        expect(stays.switched).toBeNull();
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

describe("explicit account picks", () => {
  it.effect("run where the user picked, over the thread's binding and a model pin", () =>
    Effect.gen(function* () {
      const picked = { ...turn({ instanceId: accountA, model }), explicitAccount: true as const };
      const routed = yield* route({
        settings: pinned,
        command: picked,
        threads: { [threadId]: thread(accountC) },
        pool: pool([account(accountA, 90), account(accountB, 0), account(accountC, 0)]),
      });
      expect(routed.command).toBe(picked);
      expect(routed.switched).toBeNull();
    }),
  );

  it.effect("leave provider switches and imported native threads on their account", () =>
    Effect.gen(function* () {
      const providers = pool([account(accountA, 90), account(accountB, 0)]);
      const switchCommand: OrchestrationV2ServerCommand = {
        type: "provider.switch",
        commandId,
        threadId,
        modelSelection: { instanceId: accountA, model },
      };
      expect(
        (yield* route({
          command: switchCommand,
          threads: { [threadId]: thread(accountB) },
          pool: providers,
        })).command,
      ).toBe(switchCommand);
      const imported = {
        ...create({ instanceId: accountA, model }),
        importedNativeThread: {
          ref: { driver: antigravity, nativeId: "native-1", strength: "strong" as const },
        },
      } as OrchestrationV2ServerCommand;
      expect((yield* route({ command: imported, pool: providers })).command).toBe(imported);
    }),
  );
});

describe("pooled accounts", () => {
  it.effect("put measured headroom ahead of unknown usage for a new thread", () =>
    Effect.gen(function* () {
      const unknown = { ...account(accountA, 0), usageLimits: undefined } as ServerProvider;
      const routed = yield* route({
        command: create({ instanceId: accountA, model }),
        pool: pool([unknown, account(accountB, 60)]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountB);
    }),
  );

  it.effect("share a duplicate login's cooldown", () =>
    Effect.gen(function* () {
      const same = { auth: { status: "authenticated" as const, email: "me@example.com" } };
      const routed = yield* route({
        command: create({ instanceId: accountA, model }),
        pool: pool(
          [account(accountA, 10, same), account(accountB, 5, same), account(accountC, 40)],
          new Map([[accountA, nowMs + 60_000]]),
        ),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(accountC);
    }),
  );

  it.effect("spread new threads started together across close accounts", () =>
    Effect.gen(function* () {
      const providers = [account(accountA, 10), account(accountB, 12)];
      const place = (reservations: ReadonlyMap<string, number>) =>
        route({
          command: create({ instanceId: accountA, model }),
          pool: { providers, cooldowns: new Map(), reservations },
        });
      expect(selectionOf((yield* place(new Map())).command)?.instanceId).toBe(accountA);
      const scopeOfA = accountQuotaScope(providers[0]!)!;
      const second = yield* place(new Map([[scopeOfA, 1]]));
      expect(selectionOf(second.command)?.instanceId).toBe(accountB);
    }),
  );
});

describe("Codex accounts", () => {
  const codex = ProviderDriverKind.make("codex");
  const personal = ProviderInstanceId.make("codex");
  const team = ProviderInstanceId.make("codex_team");
  const duplicate = ProviderInstanceId.make("codex_dup");
  const managed = ProviderInstanceId.make("codex_managed");
  const apiKey = ProviderInstanceId.make("codex_api");
  const gpt = "gpt-6.2";
  const codexSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    accountPools: { [codex]: true },
    providerInstances: Object.fromEntries(
      [personal, team, duplicate, managed, apiKey].map((id) => [
        id,
        { driver: codex, enabled: true },
      ]),
    ),
  } as typeof settings;
  const native = (
    instanceId: ProviderInstanceId,
    usedPercent: number | null,
    workspaceId: string,
    auth: Partial<ServerProvider["auth"]> = {},
  ): ServerProvider => ({
    ...account(instanceId, 0),
    driver: codex,
    auth: {
      status: "authenticated",
      type: "chatgpt",
      email: "me@example.com",
      workspaceId,
      ...auth,
    },
    models: [{ slug: gpt, name: "GPT", isCustom: false, capabilities: null }],
    usageLimits:
      usedPercent === null
        ? undefined
        : {
            checkedAt: "2026-11-30T11:30:00.000Z",
            windows: [
              {
                id: "secondary",
                kind: "weekly",
                label: "Weekly",
                usedPercent,
                resetsAt: "2026-12-03T00:00:00.000Z",
              },
            ],
          },
  });
  const codexThread = (instanceId: ProviderInstanceId, extra: Partial<ModelAccountThread> = {}) =>
    thread(instanceId, { modelSelection: { instanceId, model: gpt }, ...extra });

  it.effect("stay unpooled until accountPools turns Codex on", () =>
    Effect.gen(function* () {
      const command = create({ instanceId: personal, model: gpt });
      const providers = pool([native(personal, 90, "ws-1"), native(team, 10, "ws-2")]);
      expect(
        (yield* route({
          settings: { ...codexSettings, accountPools: {} },
          command,
          pool: providers,
        })).command,
      ).toBe(command);
      const pooled = yield* route({ settings: codexSettings, command, pool: providers });
      expect(selectionOf(pooled.command)?.instanceId).toBe(team);
    }),
  );

  it.effect("follow a model pin for new threads while unpooled", () =>
    Effect.gen(function* () {
      const unpooledPin = {
        ...codexSettings,
        accountPools: {},
        modelAccounts: { [codex]: { [gpt]: team } },
      };
      const providers = pool([native(personal, 0, "ws-1"), native(team, 90, "ws-2")]);
      const created = yield* route({
        settings: unpooledPin,
        command: create({ instanceId: personal, model: gpt }),
        pool: providers,
      });
      expect(selectionOf(created.command)?.instanceId).toBe(team);
      const bound = yield* route({
        settings: unpooledPin,
        command: turn({ instanceId: personal, model: gpt }),
        threads: { [threadId]: codexThread(personal) },
        pool: providers,
      });
      expect(selectionOf(bound.command)?.instanceId).toBe(personal);
    }),
  );

  it.effect("place new threads only on verified native logins with measured headroom", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        settings: codexSettings,
        command: create({ instanceId: personal, model: gpt }),
        pool: pool([
          native(personal, 80, "ws-1"),
          native(team, null, "ws-2"),
          native(managed, 0, "ws-3", { subscriptionSharing: true }),
          native(apiKey, 0, "ws-4", { type: "apiKey" }),
          native(duplicate, 50, "ws-5", { endpoint: "https://proxy.example" }),
        ]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(personal);
    }),
  );

  it.effect("move a logical default pick off an unverified default account", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        settings: codexSettings,
        command: create({ instanceId: personal, model: gpt }),
        pool: pool([native(personal, 0, "ws-1", { type: "apiKey" }), native(team, 40, "ws-2")]),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(team);
    }),
  );

  it.effect("tell apart one email's workspaces and merge its duplicate logins", () =>
    Effect.gen(function* () {
      const routed = yield* route({
        settings: codexSettings,
        command: create({ instanceId: personal, model: gpt }),
        pool: pool(
          [native(personal, 30, "ws-1"), native(duplicate, null, "ws-1"), native(team, 60, "ws-2")],
          new Map([[duplicate, nowMs + 60_000]]),
        ),
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(team);
    }),
  );

  it.effect("keep a thread on its account across restarts, with no failover", () =>
    Effect.gen(function* () {
      const providers = pool([native(personal, 100, "ws-1"), native(team, 10, "ws-2")]);
      for (const limitedInstanceId of [null, personal]) {
        const routed = yield* route({
          settings: codexSettings,
          command: turn({ instanceId: team, model: gpt }),
          threads: { [threadId]: codexThread(personal, { limitedInstanceId }) },
          pool: providers,
        });
        expect(selectionOf(routed.command)?.instanceId).toBe(personal);
        expect(routed.switched).toBeNull();
      }
      const restarted = yield* route({
        settings: codexSettings,
        command: turn({ instanceId: team, model: gpt }),
        threads: { [threadId]: codexThread(personal) },
      });
      expect(selectionOf(restarted.command)?.instanceId).toBe(personal);
    }),
  );

  it.effect("start a child on its parent's account, or fresh when that account is spent", () =>
    Effect.gen(function* () {
      const delegate = (parentAccount: ProviderInstanceId, providers: ServerProvider[]) =>
        route({
          settings: codexSettings,
          command: {
            type: "delegated_task.request",
            commandId,
            parentThreadId: parentId,
            parentRunId: RunId.make("run-parent"),
            parentNodeId: NodeId.make("node-parent"),
            task: "Look into it",
            modelSelection: { instanceId: personal, model: gpt },
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "server",
          },
          threads: { [parentId]: codexThread(parentAccount) },
          pool: pool(providers),
        });
      const inherited = yield* delegate(team, [
        native(personal, 0, "ws-1"),
        native(team, 70, "ws-2"),
      ]);
      expect(selectionOf(inherited.command)?.instanceId).toBe(team);
      const fresh = yield* delegate(team, [
        native(personal, 20, "ws-1"),
        native(team, 100, "ws-2"),
      ]);
      expect(selectionOf(fresh.command)?.instanceId).toBe(personal);
      // A task that names its account runs there, over the parent's and better headroom.
      const named: OrchestrationV2ServerCommand = {
        type: "delegated_task.request",
        commandId,
        parentThreadId: parentId,
        parentRunId: RunId.make("run-parent"),
        parentNodeId: NodeId.make("node-parent"),
        task: "Look into it",
        modelSelection: { instanceId: personal, model: gpt },
        explicitAccount: true,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      };
      const kept = yield* route({
        settings: codexSettings,
        command: named,
        threads: { [parentId]: codexThread(team) },
        pool: pool([native(personal, 90, "ws-1"), native(team, 10, "ws-2")]),
      });
      expect(kept.command).toBe(named);
    }),
  );

  it.effect(
    "pool a new logical pick away from unverified accounts but keep their anchored children",
    () =>
      Effect.gen(function* () {
        const proxy = ProviderInstanceId.make("codex_proxy");
        const settingsWithProxy = {
          ...codexSettings,
          providerInstances: {
            ...codexSettings.providerInstances,
            [proxy]: { driver: codex, enabled: true },
          },
        } as typeof settings;
        const providers = pool([
          native(personal, 5, "ws-1"),
          native(apiKey, 0, "ws-4", { type: "apiKey" }),
          native(duplicate, 0, "ws-5", { endpoint: "https://custom.example" }),
          native(proxy, 0, "ws-6", { endpoint: "http://127.0.0.1:8080" }),
          native(managed, 0, "ws-3", { subscriptionSharing: true }),
        ]);
        for (const requested of [apiKey, duplicate, proxy, managed]) {
          const command = create({ instanceId: requested, model: gpt });
          const routed = yield* route({ settings: settingsWithProxy, command, pool: providers });
          expect(selectionOf(routed.command)?.instanceId).toBe(personal);
          // A child of a thread on that account starts there too.
          const child = yield* route({
            settings: settingsWithProxy,
            command: {
              type: "delegated_task.request",
              commandId,
              parentThreadId: parentId,
              parentRunId: RunId.make("run-parent"),
              parentNodeId: NodeId.make("node-parent"),
              task: "Look into it",
              modelSelection: { instanceId: requested, model: gpt },
              runtimeMode: "full-access",
              interactionMode: "default",
              createdBy: "agent",
              creationSource: "server",
            },
            threads: { [parentId]: codexThread(requested, { limitedInstanceId: requested }) },
            pool: providers,
          });
          expect(selectionOf(child.command)?.instanceId).toBe(requested);
        }
      }),
  );

  it.effect("reject a pooled logical pick when no account is verified", () =>
    Effect.gen(function* () {
      const command = {
        ...create({ instanceId: personal, model: gpt }),
        explicitAccount: false as const,
      };
      const error = yield* route({
        settings: codexSettings,
        command,
        pool: pool([
          native(personal, 0, "ws-1", { type: "apiKey" }),
          native(managed, 0, "ws-3", { subscriptionSharing: true }),
        ]),
      }).pipe(Effect.flip);
      expect(error._tag).toBe("ModelAccountNoUsableAccountError");
    }),
  );

  it.effect("resolve pooling-disabled logical picks without executing an unverified default", () =>
    Effect.gen(function* () {
      const unpooled = { ...codexSettings, accountPools: {} };
      const providers = pool([
        native(personal, 0, "ws-1", { type: "apiKey" }),
        native(team, 40, "ws-2"),
      ]);
      const logical = {
        ...create({ instanceId: personal, model: gpt }),
        explicitAccount: false as const,
      };
      const routed = yield* route({ settings: unpooled, command: logical, pool: providers });
      expect(selectionOf(routed.command)?.instanceId).toBe(team);

      const boundTurn = {
        ...turn({ instanceId: personal, model: gpt }),
        explicitAccount: false as const,
      };
      const bound = yield* route({
        settings: unpooled,
        command: boundTurn,
        threads: { [threadId]: codexThread(personal) },
        pool: providers,
      });
      expect(selectionOf(bound.command)?.instanceId).toBe(personal);

      const explicit = {
        ...create({ instanceId: personal, model: gpt }),
        explicitAccount: true as const,
      };
      expect(
        (yield* route({ settings: unpooled, command: explicit, pool: providers })).command,
      ).toBe(explicit);
    }),
  );

  it.effect("keep a bound thread off a model pin, with no notice, and keep an explicit pick", () =>
    Effect.gen(function* () {
      const pinnedToPersonal = {
        ...codexSettings,
        modelAccounts: { [codex]: { [gpt]: personal } },
      };
      const providers = pool([native(personal, 10, "ws-1"), native(team, 50, "ws-2")]);
      // The thread runs on team, where an earlier explicit pick or placement put it.
      for (const requested of [team, personal]) {
        const routed = yield* route({
          settings: pinnedToPersonal,
          command: turn({ instanceId: requested, model: gpt }),
          threads: { [threadId]: codexThread(team) },
          pool: providers,
        });
        expect(selectionOf(routed.command)?.instanceId).toBe(team);
        expect(routed.switched).toBeNull();
      }
      // A new thread still follows the pin.
      const created = yield* route({
        settings: pinnedToPersonal,
        command: create({ instanceId: team, model: gpt }),
        pool: providers,
      });
      expect(selectionOf(created.command)?.instanceId).toBe(personal);
    }),
  );

  it.effect("honor explicit picks and model pins for unverified accounts", () =>
    Effect.gen(function* () {
      const providers = pool([
        native(personal, 10, "ws-1"),
        native(managed, 0, "ws-3", { subscriptionSharing: true }),
      ]);
      const explicit = {
        ...create({ instanceId: managed, model: gpt }),
        explicitAccount: true as const,
      };
      expect(
        (yield* route({ settings: codexSettings, command: explicit, pool: providers })).command,
      ).toBe(explicit);
      const pinnedToManaged = {
        ...codexSettings,
        modelAccounts: { [codex]: { [gpt]: managed } },
      };
      const routed = yield* route({
        settings: pinnedToManaged,
        command: create({ instanceId: personal, model: gpt }),
        pool: providers,
      });
      expect(selectionOf(routed.command)?.instanceId).toBe(managed);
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
