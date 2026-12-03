import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId, type BotId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import { messageBot, resolveBot } from "./BotMessaging.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import { capSpentKey, usageDay } from "./BotUsage.ts";

const PROJECT = ProjectId.make("bot-project");

interface Sent {
  readonly threadId: string;
  readonly senderThreadId: string | undefined;
  readonly text: string;
  readonly mode: string;
  readonly createdBy: string;
}

/** Bot threads by id, the messages they were sent, and how each target replies. */
interface World {
  readonly threads: Map<string, { readonly botId: BotId | undefined }>;
  readonly sent: Sent[];
  reply:
    | {
        readonly status: "completed" | "failed" | "waiting";
        readonly text: string;
        readonly phase?: "commentary" | "final_answer";
        readonly continuationRunId?: RunId;
      }
    | "timeout";
}

const makeWorld = (): World => ({ threads: new Map(), sent: [], reply: "timeout" });

const fakeOrchestration = (world: World) =>
  Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({
      getThreadShell: (threadId) =>
        Effect.succeed(
          world.threads.has(threadId)
            ? ({
                id: threadId,
                projectId: PROJECT,
                deletedAt: null,
                managedByBotId: world.threads.get(threadId)?.botId,
              } as never)
            : null,
        ),
      findManagedBotThreadId: (botId) =>
        Effect.succeed(
          [...world.threads.entries()].find(([, thread]) => thread.botId === botId)?.[0] ===
            undefined
            ? null
            : ThreadId.make(
                [...world.threads.entries()].find(([, thread]) => thread.botId === botId)![0],
              ),
        ),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      sendToThread: (input) =>
        Effect.sync(() => {
          world.sent.push({
            threadId: input.threadId,
            senderThreadId: input.senderThreadId,
            text: input.text,
            mode: input.mode,
            createdBy: input.createdBy,
          });
          return { run: { id: RunId.make(`run-${world.sent.length}`) } } as never;
        }),
      waitForThread: (input) =>
        Effect.succeed(
          world.reply === "timeout"
            ? { threadId: input.threadId, run: { id: input.runId } as never, timedOut: true }
            : {
                threadId: input.threadId,
                run: {
                  id: world.reply.continuationRunId ?? input.runId,
                  status: world.reply.status,
                } as never,
                timedOut: false,
              },
        ),
      getThreadRecords: (_threadId, _fields, filter) => {
        const runId = filter?.turnItemRunId ?? filter?.messageRunIds?.[0];
        const reply = world.reply;
        const turnItems =
          reply === "timeout"
            ? []
            : [
                ...(reply.continuationRunId === undefined || reply.continuationRunId === runId
                  ? [{ text: reply.text, phase: reply.phase }]
                  : []),
                { text: "One more update.", phase: "commentary" },
              ].map((item) => ({ ...item, type: "assistant_message", streaming: false, runId }));
        return Effect.succeed({
          turnItems,
          messages: turnItems.map((item) => ({ role: "assistant", text: item.text, runId })),
        } as never);
      },
    }),
  );

const botLayers = (filename: string) => {
  const store = BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(filename)));
  return Layer.mergeAll(
    store,
    BotTurnContext.layer.pipe(Layer.provide(Layer.mergeAll(store, BotMemory.layer))),
  ).pipe(Layer.provideMerge(NodeServices.layer));
};

/** Lumi and Kai with their own threads, plus a normal thread. */
const seed = Effect.fn("seed")(function* (world: World, kaiCap: number | null = null) {
  const store = yield* BotStore.BotStore;
  const lumi = yield* store.create({
    handle: "lumi",
    name: "Lumi",
    rolePrompt: "Lumi.",
    main: true,
    character: "lumi",
    memoryRoot: "/tmp/t3-bot-messaging/lumi",
  });
  const kai = yield* store.create({
    handle: "kai",
    name: "Kai",
    rolePrompt: "Kai.",
    main: false,
    character: "kai",
    memoryRoot: "/tmp/t3-bot-messaging/kai",
    dailyTokenCap: kaiCap,
  });
  const nova = yield* store.create({
    handle: "nova",
    name: "Nova",
    rolePrompt: "Nova.",
    main: false,
    character: "custom",
    memoryRoot: "/tmp/t3-bot-messaging/nova",
  });
  world.threads.set("thread-lumi", { botId: lumi.id });
  world.threads.set("thread-kai", { botId: kai.id });
  world.threads.set("thread-nova", { botId: nova.id });
  world.threads.set("thread-plain", { botId: undefined });
  return { lumi, kai, nova };
});

const failureOf = <A, E extends { readonly reason: string; readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => ({ reason: error.reason, message: error.message })),
  );

describe("message_bot", () => {
  it.effect("delivers the message as a turn in the target's thread and returns its reply", () => {
    const world = makeWorld();
    world.reply = {
      status: "completed",
      text: "Kai here: the build is green.",
      phase: "final_answer",
      continuationRunId: RunId.make("continued-run"),
    };
    return Effect.gen(function* () {
      const { lumi, kai } = yield* seed(world);
      const result = yield* messageBot({
        callerThreadId: ThreadId.make("thread-lumi"),
        target: "@Kai",
        message: "Is the build green?",
      });
      assert.strictEqual(result.status, "replied");
      assert.strictEqual(result.reply, "Kai here: the build is green.");
      assert.deepStrictEqual(result.bot, { id: kai.id, handle: "kai", name: "Kai" });
      assert.deepStrictEqual(result.from, { id: lumi.id, handle: "lumi", name: "Lumi" });
      // Attributed to Lumi's thread and queued, so it never steers a turn Tarun is in.
      assert.deepStrictEqual(world.sent, [
        {
          threadId: "thread-kai",
          senderThreadId: "thread-lumi",
          text: "Is the build green?",
          mode: "queue",
          createdBy: "agent",
        },
      ]);
      const stored = yield* (yield* BotStore.BotStore).getHandoff(result.handoffId);
      assert.strictEqual(stored?.status, "replied");
      assert.strictEqual(stored?.reply, "Kai here: the build is green.");
      assert.strictEqual(stored?.targetThreadId, "thread-kai");
      assert.strictEqual(stored?.runId, "run-1");
      assert.strictEqual(stored?.depth, 1);
      assert.notStrictEqual(stored?.completedAt, null);
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("resolves bots by handle or name and never an archived one", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const { kai } = yield* seed(world);
      const bots = yield* store.list();
      assert.strictEqual(resolveBot(bots, "kai")?.id, kai.id);
      assert.strictEqual(resolveBot(bots, " @KAI ")?.id, kai.id);
      assert.strictEqual(resolveBot(bots, "Kai")?.id, kai.id);
      yield* store.archive(kai.handle);
      assert.strictEqual(resolveBot(yield* store.list(), "kai"), null);
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("refuses itself, unknown bots and threads that are no bot's", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* seed(world);
      const self = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-lumi"), target: "lumi", message: "Hi" }),
      );
      assert.strictEqual(self.reason, "self");
      const unknown = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-lumi"), target: "Zed", message: "Hi" }),
      );
      assert.strictEqual(unknown.reason, "unknown_bot");
      assert.include(unknown.message, "You can message: Kai, Nova.");
      const plain = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-plain"), target: "kai", message: "Hi" }),
      );
      assert.strictEqual(plain.reason, "not_a_bot_thread");
      assert.strictEqual(world.sent.length, 0);
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("stops a chain at the depth limit and refuses messaging back a bot that waits", () => {
    const world = makeWorld();
    world.reply = { status: "completed", text: "ok" };
    return Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const { lumi, kai, nova } = yield* seed(world);
      // Lumi is waiting on Kai: Kai's thread is answering Lumi.
      yield* store.handoff({
        fromBotId: lumi.id,
        toBotId: kai.id,
        sourceThreadId: "thread-lumi",
        targetThreadId: "thread-kai",
        prompt: "Question",
        depth: 1,
      });
      const loop = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-kai"), target: "lumi", message: "?" }),
      );
      assert.strictEqual(loop.reason, "loop");
      assert.include(loop.message, "Lumi is waiting on your reply already");

      // Kai may still ask Nova, one level deeper.
      const nested = yield* messageBot({
        callerThreadId: ThreadId.make("thread-kai"),
        target: "nova",
        message: "Can you check?",
      });
      assert.strictEqual((yield* store.getHandoff(nested.handoffId))?.depth, 2);

      // A chain already at the limit stops there.
      yield* store.handoff({
        fromBotId: kai.id,
        toBotId: nova.id,
        sourceThreadId: "thread-kai",
        targetThreadId: "thread-nova",
        prompt: "Deep",
        depth: BotStore.HANDOFF_DEPTH_LIMIT,
      });
      const deep = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-nova"), target: "kai", message: "?" }),
      );
      assert.strictEqual(deep.reason, "depth");
      assert.strictEqual(world.sent.length, 1);
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("refuses a target whose own daily cap is spent", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      const { kai } = yield* seed(world, 100);
      const day = usageDay(yield* DateTime.now);
      yield* store.writeJsonSetting(capSpentKey(kai.id, day), true);
      const capped = yield* failureOf(
        messageBot({ callerThreadId: ThreadId.make("thread-lumi"), target: "kai", message: "Hi" }),
      );
      assert.strictEqual(capped.reason, "cap");
      assert.include(capped.message, "Kai's daily token cap is spent");
      assert.strictEqual(world.sent.length, 0);
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("returns without a reply on timeout and records how each exchange ended", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const store = yield* BotStore.BotStore;
      yield* seed(world);
      const timedOut = yield* messageBot({
        callerThreadId: ThreadId.make("thread-lumi"),
        target: "kai",
        message: "Slow question",
        timeoutMs: 1_000,
      });
      assert.strictEqual(timedOut.status, "timed_out");
      assert.strictEqual(timedOut.reply, null);
      assert.include(timedOut.note ?? "", "don't send the message again");
      assert.strictEqual((yield* store.getHandoff(timedOut.handoffId))?.status, "timed_out");

      world.reply = { status: "failed", text: "Partial", phase: "commentary" };
      const failed = yield* messageBot({
        callerThreadId: ThreadId.make("thread-lumi"),
        target: "kai",
        message: "Failing question",
      });
      assert.strictEqual(failed.status, "failed");
      assert.strictEqual(failed.reply, null);
      assert.strictEqual(
        (yield* store.getHandoff(failed.handoffId))?.error,
        "Kai's turn ended failed.",
      );
    }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(":memory:"))));
  });

  it.effect("keeps the exchange across a restart and closes ones a restart cut off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-messages-" });
      const file = path.join(dir, "bots.sqlite");
      const world = makeWorld();
      world.reply = { status: "completed", text: "Saved reply" };
      const first = yield* Effect.gen(function* () {
        const { lumi, kai } = yield* seed(world);
        const result = yield* messageBot({
          callerThreadId: ThreadId.make("thread-lumi"),
          target: "kai",
          message: "Remember this",
        });
        const pending = yield* (yield* BotStore.BotStore).handoff({
          fromBotId: lumi.id,
          toBotId: kai.id,
          sourceThreadId: "thread-lumi",
          targetThreadId: "thread-kai",
          prompt: "Cut off",
          depth: 1,
        });
        return { handoffId: result.handoffId, pendingId: pending.id };
      }).pipe(Effect.provide(Layer.mergeAll(fakeOrchestration(world), botLayers(file))));
      yield* Effect.gen(function* () {
        const store = yield* BotStore.BotStore;
        const kept = yield* store.getHandoff(first.handoffId);
        assert.strictEqual(kept?.prompt, "Remember this");
        assert.strictEqual(kept?.reply, "Saved reply");
        assert.strictEqual(yield* store.abandonPendingHandoffs(), 1);
        assert.strictEqual((yield* store.getHandoff(first.pendingId))?.status, "abandoned");
        assert.strictEqual(yield* store.pendingHandoffInto("thread-kai"), null);
      }).pipe(Effect.provide(botLayers(file)));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
