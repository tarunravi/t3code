import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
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

describe("Lumi's main thread", () => {
  it.layer(layerTest)("startup", (it) => {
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
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        );
        const first = yield* BotRuntime.ensureMainThread().pipe(Effect.provide(deps));
        const second = yield* BotRuntime.ensureMainThread().pipe(Effect.provide(deps));
        assert.strictEqual(first, second);
        assert.strictEqual(yield* Ref.get(creates), 1);
        const row = yield* Ref.get(created);
        assert.deepStrictEqual(
          row?.modelSelection,
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
        );
        const store = yield* BotStore.BotStore;
        const lumi = yield* store.getByHandle("lumi");
        assert.ok(lumi);
        assert.strictEqual(lumi.modelPath, null);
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
