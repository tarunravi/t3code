import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { hatchRoutineId } from "@t3tools/bots/hatch";
import { mentionedHandles } from "@t3tools/bots/mentions";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import { noteSignal } from "./BotRouter.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import { lumiRolePrompt } from "./mainBot.ts";

const storeLayer = BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(":memory:")));
const layerTest = Layer.mergeAll(
  storeLayer,
  BotMemory.layer,
  BotTurnContext.layer.pipe(Layer.provide(Layer.mergeAll(storeLayer, BotMemory.layer))),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("bot store", () => {
  it.layer(layerTest)("store", (it) => {
    it.effect("adds concise work guidance once to existing and newly created bot threads", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-context-" });
        const store = yield* BotStore.BotStore;
        const context = yield* BotTurnContext.BotTurnContext;
        const existingThreadId = ThreadId.make("existing-bot-thread");
        const existingBot = yield* store.create({
          handle: "existing",
          name: "Existing",
          rolePrompt: "Use a calm tone.",
          main: false,
          character: "lumi",
          memoryRoot: path.join(root, "existing"),
        });
        yield* store.update(existingBot.id, { mainThreadId: existingThreadId });
        const newBot = yield* store.create({
          handle: "new-bot",
          name: "New Bot",
          rolePrompt: "Use a direct tone.",
          main: false,
          character: "kai",
          memoryRoot: path.join(root, "new-bot"),
        });

        const existing = yield* context.entriesFor({ id: existingThreadId });
        const created = yield* context.entriesFor({
          id: ThreadId.make("new-bot-thread"),
          managedByBotId: newBot.id,
        });
        const ordinary = yield* context.entriesFor({ id: ThreadId.make("ordinary-v2-thread") });

        for (const [entries, rolePrompt] of [
          [existing, existingBot.rolePrompt],
          [created, newBot.rolePrompt],
        ] as const) {
          const prompt = entries.map((entry) => entry.text).join("\n\n");
          assert.include(prompt, rolePrompt);
          assert.lengthOf(prompt.match(/Do routine work silently\./gu) ?? [], 1);
          assert.include(
            prompt,
            "End requested work with the outcome and any action I need to take.",
          );
        }
        assert.deepEqual(ordinary, []);
      }),
    );

    it.effect("keeps bots, memory, hatch links, handoff depth, rooms, caps, and the cursor", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-" });
        const store = yield* BotStore.BotStore;
        const memory = yield* BotMemory.BotMemory;
        const lumi = yield* store.create({
          handle: "lumi",
          name: "Lumi",
          rolePrompt: lumiRolePrompt,
          main: true,
          character: "lumi",
          memoryRoot: path.join(root, "lumi"),
          dailyTokenCap: 20,
        });
        const kai = yield* store.create({
          handle: "kai",
          name: "Kai",
          rolePrompt: "Calm senior.",
          main: false,
          character: "kai",
          memoryRoot: path.join(root, "kai"),
          sealed: true,
          toolAllowlist: ["memory_read"],
        });
        yield* memory.write(lumi, "IDENTITY.md", lumiRolePrompt);
        yield* memory.write(lumi, "MEMORY.md", "- one\n");
        const invalid = yield* memory.read(lumi, "../secret").pipe(Effect.flip);
        assert.strictEqual(invalid.reason, "invalid");
        const context = yield* BotTurnContext.BotTurnContext;
        const entries = yield* context.entriesFor({
          id: "thread-1" as never,
          managedByBotId: lumi.id,
        });
        assert.strictEqual(entries.length, 1);
        assert.isTrue(entries[0]?.text.includes("Lumi"));
        // Bots delegate through T3 and reach each other with message_bot.
        assert.include(entries[0]?.text, "use T3's `delegate_task`");
        assert.include(entries[0]?.text, "use `message_bot`");
        assert.include(entries[0]?.text, "Kai (@kai)");
        yield* store.linkRoutine(lumi.id, hatchRoutineId(lumi.id, "morning"));
        assert.strictEqual((yield* store.addTokens(lumi.id, "2026-11-29", 15)).ok, true);
        assert.strictEqual((yield* store.addTokens(lumi.id, "2026-11-29", 10)).ok, false);
        assert.strictEqual(
          yield* store
            .handoff({
              fromBotId: lumi.id,
              toBotId: kai.id,
              sourceThreadId: "thread-1",
              prompt: "Look at the failing test.",
              depth: 1,
            })
            .pipe(Effect.map((result) => result.id.length > 0)),
          true,
        );
        const deep = yield* store
          .handoff({
            fromBotId: lumi.id,
            toBotId: kai.id,
            sourceThreadId: "thread-1",
            prompt: "Again.",
            depth: 4,
          })
          .pipe(Effect.flip);
        assert.strictEqual(deep._tag, "BotStoreError");
        yield* store.joinRoom("room-1", lumi.id);
        yield* store.joinRoom("room-1", kai.id);
        assert.strictEqual((yield* store.roomBots("room-1")).length, 2);
        assert.deepStrictEqual(mentionedHandles("ping @kai about @lumi"), ["kai", "lumi"]);
        assert.strictEqual(
          yield* noteSignal({ botId: lumi.id, sequence: 2, signal: "turn" }),
          "applied",
        );
        assert.strictEqual(
          yield* noteSignal({ botId: lumi.id, sequence: 2, signal: "idle" }),
          "stale",
        );
        assert.strictEqual((yield* store.get(lumi.id))?.characterState, "thinking");
        const overflow = Array.from(
          { length: 80 },
          (_, index) => `- note ${index} ${"x".repeat(80)}`,
        ).join("\n");
        yield* memory.write(lumi, "MEMORY.md", `${overflow}\n`);
        const tidy = yield* memory.tidy(lumi);
        assert.isTrue(tidy.moved > 0);
        const threadId = ThreadId.make("lumi-chat");
        yield* store.update(lumi.id, { mainThreadId: threadId });
        assert.isTrue(yield* store.archive(lumi.handle));
        const archived = yield* store.get(lumi.id);
        assert.ok(archived?.archivedAt);
        assert.strictEqual(archived?.mainThreadId, threadId);
        assert.strictEqual(yield* store.update(lumi.id, { characterState: "idle" }), null);
        assert.isTrue((yield* memory.read(lumi, "topics/memory-archive.md"))?.includes("- note"));
      }),
    );
  });

  it.effect("creates the bots directory before opening sqlite", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-db-" });
      const filename = path.join(root, "nested", "bots.sqlite");
      const created = yield* Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        return yield* store.create({
          handle: "lumi",
          name: "Lumi",
          rolePrompt: lumiRolePrompt,
          main: true,
          character: "lumi",
          memoryRoot: path.join(root, "lumi"),
        });
      }).pipe(Effect.provide(BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(filename)))));
      assert.strictEqual(created.handle, "lumi");
      assert.strictEqual(yield* fs.exists(filename), true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
