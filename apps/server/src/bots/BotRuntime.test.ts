import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BotId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type Project,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotRuntime from "./BotRuntime.ts";
import * as BotStore from "./BotStore.ts";

const storeLayer = BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(":memory:")));
const layerTest = Layer.mergeAll(
  storeLayer,
  BotMemory.layer,
  ServerConfig.layerTest("/tmp", { prefix: "t3-bot-runtime-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };

describe("bot creation and threads", () => {
  it.layer(layerTest)("startup", (it) => {
    it.effect("does not seed Lumi or Kai on a fresh home", () =>
      Effect.gen(function* () {
        const creates = yield* Ref.make(0);
        const deps = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: () =>
              Ref.update(creates, (count) => count + 1).pipe(
                Effect.as({ sequence: 1, storedEvents: [] }),
              ),
            findManagedBotThreadId: () => Effect.succeed(null),
            findThread: () => Effect.succeed(null),
          }),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        );
        yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
        const store = yield* BotStore.BotStore;
        assert.deepStrictEqual(yield* store.list(), []);
        assert.strictEqual(yield* Ref.get(creates), 0);
      }),
    );

    it.effect("creates one thread through thread.create and remembers its id", () =>
      Effect.gen(function* () {
        const created = yield* Ref.make<{
          readonly id: ThreadId;
          readonly botId: BotId;
          readonly modelSelection: ModelSelection;
        } | null>(null);
        const creates = yield* Ref.make(0);
        const projectId = ProjectId.make("proj-lumi");
        const deps = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: (command) =>
              Effect.gen(function* () {
                if (command.type !== "thread.create" || command.managedByBotId === undefined) {
                  return yield* Effect.die("expected a bot thread.create");
                }
                yield* Ref.update(creates, (count) => count + 1);
                yield* Ref.set(created, {
                  id: command.threadId,
                  botId: command.managedByBotId,
                  modelSelection: command.modelSelection,
                });
                return { sequence: 1, storedEvents: [] };
              }),
            findManagedBotThreadId: (botId) =>
              Ref.get(created).pipe(Effect.map((row) => (row?.botId === botId ? row.id : null))),
            findThread: (id) =>
              Ref.get(created).pipe(
                Effect.map((row) =>
                  row?.id === id
                    ? ({
                        id,
                        managedByBotId: row.botId,
                        deletedAt: null,
                      } as OrchestrationV2AppThread)
                    : null,
                ),
              ),
          }),
          Layer.mock(ProjectService.ProjectService)({
            bootstrap: () =>
              Effect.succeed({
                created: true,
                project: { id: projectId } as Project,
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              bots: { ...DEFAULT_SERVER_SETTINGS.bots, parentModelSelection: opus },
            }),
          }),
        );
        const bot = yield* BotRuntime.createBot({
          name: "Lumi",
          characterMode: true,
          character: "lumi",
        }).pipe(Effect.provide(deps));
        const first = bot?.mainThreadId;
        yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
        const second = (yield* (yield* BotStore.BotStore).getByHandle("lumi"))?.mainThreadId;
        assert.ok(first);
        assert.strictEqual(first, second);
        assert.strictEqual(yield* Ref.get(creates), 1);
        const row = yield* Ref.get(created);
        // A new bot has no pin of its own and follows the bot parent model.
        assert.deepStrictEqual(row?.modelSelection, opus);
        const store = yield* BotStore.BotStore;
        const lumi = yield* store.getByHandle("lumi");
        assert.ok(lumi);
        assert.strictEqual(lumi.modelPath, null);
        assert.strictEqual(lumi.character, "lumi");
        assert.strictEqual(lumi.characterMode, true);
        assert.strictEqual(lumi.main, false);
        assert.isTrue(lumi.rolePrompt.includes("You are Lumi"));
        assert.strictEqual(lumi.preferredModel, null);
        assert.strictEqual(lumi.mainThreadId, first);
        assert.strictEqual(lumi.projectId, projectId);
        assert.strictEqual(
          yield* store.readJsonSetting(BotRuntime.mainThreadSettingKey(lumi.id)),
          first,
        );
      }),
    );
  });
});

describe("existing bots and settings", () => {
  it.layer(layerTest)("Lumi and Kai rows", (it) => {
    it.effect(
      "keeps existing bots running with their threads, and a preferred model switches it",
      () =>
        Effect.gen(function* () {
          const threads = yield* Ref.make<ReadonlyArray<{ id: ThreadId; botId: BotId }>>([]);
          const switched = yield* Ref.make<ReadonlyArray<{ threadId: ThreadId; model: string }>>(
            [],
          );
          const deps = Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              dispatch: (command) =>
                Effect.gen(function* () {
                  if (command.type === "thread.create" && command.managedByBotId !== undefined) {
                    const botId = command.managedByBotId;
                    yield* Ref.update(threads, (rows) => [
                      ...rows,
                      { id: command.threadId, botId },
                    ]);
                  } else if (command.type === "thread.model-selection.set") {
                    const row = { threadId: command.threadId, model: command.modelSelection.model };
                    yield* Ref.update(switched, (rows) => [...rows, row]);
                  } else {
                    return yield* Effect.die(`unexpected ${command.type}`);
                  }
                  return { sequence: 1, storedEvents: [] };
                }),
              findManagedBotThreadId: (botId) =>
                Ref.get(threads).pipe(
                  Effect.map((rows) => rows.find((row) => row.botId === botId)?.id ?? null),
                ),
              listManagedBotThreadIds: (botId) =>
                Ref.get(threads).pipe(
                  Effect.map((rows) =>
                    rows.filter((row) => row.botId === botId).map((row) => row.id),
                  ),
                ),
              findThread: (id) =>
                Ref.get(threads).pipe(
                  Effect.map((rows) => {
                    const row = rows.find((candidate) => candidate.id === id);
                    return row === undefined
                      ? null
                      : ({
                          id,
                          managedByBotId: row.botId,
                          deletedAt: null,
                          archivedAt: null,
                        } as OrchestrationV2AppThread);
                  }),
                ),
            }),
            Layer.mock(ProjectService.ProjectService)({
              bootstrap: (input) =>
                Effect.succeed({ created: true, project: { id: input.projectId } as Project }),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            }),
          );
          const store = yield* BotStore.BotStore;
          yield* store.create({
            handle: "lumi",
            name: "Lumi",
            rolePrompt: "Lumi persona",
            main: true,
            character: "lumi",
            memoryRoot: "/tmp/t3-bot-runtime/lumi",
          });
          yield* store.create({
            handle: "kai",
            name: "Kai",
            rolePrompt: "Kai persona",
            main: false,
            character: "kai",
            memoryRoot: "/tmp/t3-bot-runtime/kai",
          });
          yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
          yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
          const kai = yield* store.getByHandle("kai");
          assert.ok(kai);
          assert.strictEqual(kai.main, false);
          assert.strictEqual(kai.character, "kai");
          assert.strictEqual((yield* Ref.get(threads)).length, 2);
          assert.strictEqual(kai.mainThreadId, `bot-main:${kai.id}`);

          const updated = yield* BotRuntime.updateBotSettings(kai, {
            preferredModel: { instanceId: "grok", model: "grok-4.7" },
            dailyTokenCap: 50_000,
            modelPath: "avatar/model/model3.json",
          }).pipe(Effect.provide(deps));
          assert.deepStrictEqual(updated?.preferredModel, {
            instanceId: "grok",
            model: "grok-4.7",
          });
          assert.strictEqual(updated?.dailyTokenCap, 50_000);
          assert.strictEqual(updated?.modelPath, "avatar/model/model3.json");
          assert.deepStrictEqual(yield* Ref.get(switched), [
            { threadId: ThreadId.make(`bot-main:${kai.id}`), model: "grok-4.7" },
          ]);

          yield* BotRuntime.updateBotSettings(kai, { dailyTokenCap: null }).pipe(
            Effect.provide(deps),
          );
          assert.strictEqual((yield* Ref.get(switched)).length, 1);
          assert.strictEqual((yield* store.getByHandle("kai"))?.dailyTokenCap, null);

          yield* BotRuntime.updateBotSettings(kai, { main: true }).pipe(Effect.provide(deps));
          assert.strictEqual((yield* store.getByHandle("kai"))?.main, true);
          assert.strictEqual((yield* store.getByHandle("lumi"))?.main, false);

          const extra = yield* BotRuntime.createBotThread(kai).pipe(Effect.provide(deps));
          assert.isTrue(extra.startsWith(`bot-thread:${kai.id}:`));
          const kaiThreads = (yield* Ref.get(threads)).filter((row) => row.botId === kai.id);
          assert.strictEqual(kaiThreads.length, 2);

          yield* BotRuntime.updateBotSettings(kai, { preferredModel: opus }).pipe(
            Effect.provide(deps),
          );
          assert.deepStrictEqual((yield* Ref.get(switched)).slice(1), [
            { threadId: ThreadId.make(`bot-main:${kai.id}`), model: opus.model },
            { threadId: extra, model: opus.model },
          ]);
        }),
    );
  });
});

describe("bot model selection", () => {
  const grok = { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" };

  it.effect("uses the bot's preferredModel, then the bot parent, then the server default", () =>
    Effect.gen(function* () {
      const withParent = {
        ...DEFAULT_SERVER_SETTINGS,
        bots: { ...DEFAULT_SERVER_SETTINGS.bots, parentModelSelection: opus },
      };
      assert.deepStrictEqual(
        yield* BotRuntime.botModelSelection(
          { preferredModel: { instanceId: "grok", model: "grok-4.7" } },
          withParent,
        ),
        grok,
      );
      assert.deepStrictEqual(
        yield* BotRuntime.botModelSelection({ preferredModel: null }, withParent),
        opus,
      );
      assert.deepStrictEqual(
        yield* BotRuntime.botModelSelection(
          { preferredModel: null },
          { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: grok },
        ),
        grok,
      );
      assert.deepStrictEqual(
        yield* BotRuntime.botModelSelection({ preferredModel: null }, DEFAULT_SERVER_SETTINGS),
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );
    }),
  );
});

describe("seeded model migration", () => {
  const legacy = { instanceId: "grok", model: "grok-4.7" };
  const deps = Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
      findManagedBotThreadId: () => Effect.succeed(null),
      listManagedBotThreadIds: () => Effect.succeed([]),
      findThread: () => Effect.succeed(null),
    }),
    Layer.mock(ProjectService.ProjectService)({
      bootstrap: (input) =>
        Effect.succeed({ created: true, project: { id: input.projectId } as Project }),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
  );
  const oldSeed = (handle: "lumi" | "kai", preferredModel: typeof legacy | null) =>
    Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      return yield* store.create({
        handle,
        name: handle,
        rolePrompt: "",
        main: handle === "lumi",
        character: handle,
        memoryRoot: `/tmp/t3-bot-migration/${handle}`,
        preferredModel,
      });
    });

  it.layer(layerTest)("an untouched Grok seed", (it) => {
    it.effect("is cleared once, and a later re-pick of Grok stays", () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        yield* oldSeed("lumi", legacy);
        yield* oldSeed("kai", { instanceId: "codex", model: "gpt-6.2" });
        const nova = yield* store.create({
          handle: "nova",
          name: "Nova",
          rolePrompt: "",
          main: false,
          character: "lumi",
          memoryRoot: "/tmp/t3-bot-migration/nova",
          preferredModel: legacy,
        });
        yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
        assert.deepStrictEqual((yield* store.get(nova.id))?.preferredModel, legacy);
        const lumi = yield* store.getByHandle("lumi");
        assert.strictEqual(lumi?.preferredModel, null);
        // Kai's model is not the seed value, so it is the user's and stays.
        assert.deepStrictEqual((yield* store.getByHandle("kai"))?.preferredModel, {
          instanceId: "codex",
          model: "gpt-6.2",
        });
        assert.ok(lumi);
        yield* BotRuntime.updateBotSettings(lumi, { preferredModel: legacy }).pipe(
          Effect.provide(deps),
        );
        yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
        assert.deepStrictEqual((yield* store.getByHandle("lumi"))?.preferredModel, legacy);
      }),
    );
  });

  it.layer(layerTest)("an edited Grok pick", (it) => {
    it.effect("is kept when the user saved that model", () =>
      Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const lumi = yield* oldSeed("lumi", legacy);
        yield* store.writeJsonSetting(BotRuntime.preferredModelEditedKey(lumi.id), true);
        yield* BotRuntime.ensureBotThreads().pipe(Effect.provide(deps));
        assert.deepStrictEqual((yield* store.getByHandle("lumi"))?.preferredModel, legacy);
        assert.strictEqual(
          yield* store.readJsonSetting(BotRuntime.seededModelMigrationKey(lumi.id)),
          "kept",
        );
      }),
    );
  });
});

describe("bot turn billing", () => {
  const base = {
    id: "turn-1",
    status: "completed",
  } as unknown as Parameters<typeof BotRuntime.billableTurnUsage>[0];

  it("prefers the provider's per-turn counters", () => {
    assert.deepStrictEqual(
      BotRuntime.billableTurnUsage({
        ...base,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 21703,
          outputTokens: 1,
        },
      }),
      { usedTokens: 21704, inputTokens: 21703, outputTokens: 1 },
    );
  });

  it("falls back to the turn's context snapshot, and bills nothing without either", () => {
    assert.deepStrictEqual(
      BotRuntime.billableTurnUsage({
        ...base,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
        },
        tokenUsage: { usedTokens: 500, updatedAt: "2026-11-29T00:00:00.000Z" },
      }),
      { usedTokens: 500 },
    );
    assert.strictEqual(
      BotRuntime.billableTurnUsage({
        ...base,
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
        },
      }),
      null,
    );
  });
});
