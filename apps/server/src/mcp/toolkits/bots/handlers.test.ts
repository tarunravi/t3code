import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadWaitResult,
  type Project,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as BotMemory from "../../../bots/BotMemory.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as BotTurnContext from "../../../bots/BotTurnContext.ts";
import * as BotDatabase from "../../../bots/BotDatabase.ts";
import { capSpentKey, usageDay } from "../../../bots/BotUsage.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as BotsHandlers from "./handlers.ts";
import { BotsToolkit } from "./tools.ts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");

interface World {
  /** One bot database per test, shared by its sessions. */
  readonly database: string;
  readonly sends: Array<OrchestratorMcpThreadSendInput>;
  readonly botThreads: Map<string, ThreadId>;
  /** Thread ids whose shell reports a running turn. */
  readonly running: Set<string>;
  wait: Pick<OrchestratorMcpThreadWaitResult, "status" | "timedOut">;
  reply: string;
}

type Caller =
  | { readonly kind: "client"; readonly access: "full-access" | "approval-required" | "read-only" }
  | { readonly kind: "bot"; readonly threadId: string; readonly runtimeMode?: RuntimeMode }
  | { readonly kind: "no-orchestration" };

const botIdOf = (threadId: string) => threadId.replace(/^bot-main:/u, "");

const harness = (world: World, caller: Caller) => {
  const store = BotStore.layer.pipe(Layer.provide(BotDatabase.layerAt(world.database)));
  const bots = Layer.mergeAll(
    store,
    BotMemory.layer,
    BotTurnContext.layer.pipe(Layer.provide(Layer.mergeAll(store, BotMemory.layer))),
  );
  const shell = (threadId: string) =>
    ({
      id: ThreadId.make(threadId),
      projectId: `bot-project:${botIdOf(threadId)}`,
      managedByBotId: botIdOf(threadId),
      runtimeMode: caller.kind === "bot" ? (caller.runtimeMode ?? "full-access") : "full-access",
      interactionMode: "default",
      archivedAt: null,
      deletedAt: null,
      activeRunId: RunId.make("run-caller"),
      providerInstanceId: CLAUDE,
      pendingBackgroundTasks: [],
      status: "completed",
      activityRunStatus: world.running.has(threadId) ? "running" : null,
    }) as never;
  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment"),
    requestNamespace: "test",
    issuedAt: 0,
    capabilities: new Set<McpInvocationContext.McpCapability>(
      caller.kind === "no-orchestration"
        ? []
        : caller.kind === "bot"
          ? ["orchestration", "bot"]
          : ["orchestration"],
    ),
    thread:
      caller.kind === "bot"
        ? {
            threadId: ThreadId.make(caller.threadId),
            providerSessionId: "session",
            providerInstanceId: CLAUDE,
          }
        : undefined,
    client:
      caller.kind === "client"
        ? { sessionId: "session-1", label: "Claude Code", access: caller.access }
        : undefined,
  };
  return Layer.mergeAll(
    bots,
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    ServerSettings.layerTest(),
    Layer.mock(Orchestrator.OrchestratorV2)({
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.create" && command.managedByBotId !== undefined) {
            world.botThreads.set(command.managedByBotId, command.threadId);
          }
          return { sequence: 1, storedEvents: [] };
        }),
      findManagedBotThreadId: (botId) => Effect.succeed(world.botThreads.get(botId) ?? null),
      listManagedBotThreadIds: (botId) => {
        const threadId = world.botThreads.get(botId);
        return Effect.succeed(threadId === undefined ? [] : [threadId]);
      },
      findThread: (threadId) =>
        Effect.succeed(
          world.botThreads.get(botIdOf(threadId)) === threadId ? shell(threadId) : null,
        ),
      getThreadShell: (threadId) => Effect.succeed(shell(threadId)),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shell(threadId)),
      getShellSnapshot: (options) =>
        Effect.succeed({ threads: (options?.threadIds ?? []).map(shell) } as never),
      getThreadRecords: (_threadId, _fields, filter) =>
        Effect.succeed({
          messages: [
            { role: "assistant", runId: filter?.messageRunIds?.[0], text: "Thinking." },
            { role: "assistant", runId: filter?.messageRunIds?.[0], text: world.reply },
          ],
        } as never),
    }),
    Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
      sendToThread: (_scope, input) =>
        Effect.sync(() => {
          world.sends.push(input);
          return {
            threadId: input.threadId,
            messageId: "message-1",
            runId: RunId.make(`run-${world.sends.length}`),
            status: "queued",
            delivery: "queued",
          } as never;
        }),
      waitForThread: (_scope, input) =>
        Effect.succeed({
          threadId: input.threadId,
          runId: input.runId ?? null,
          ...world.wait,
        }),
      readThread: (_scope, input) =>
        Effect.succeed({
          items: [
            {
              type: "assistant_message",
              text: "Hi there.",
              createdBy: "agent",
              creationSource: "server",
              runId: "run-1",
              updatedAt: "2",
            },
            {
              type: "user_message",
              text: "Hello",
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: "coordinator",
              runId: "run-1",
              updatedAt: "1",
            },
          ].slice(0, input.limit),
        } as unknown as OrchestratorMcpThreadReadResult),
    }),
    Layer.mock(ProjectService.ProjectService)({
      bootstrap: ({ projectId }) =>
        Effect.succeed({ created: true, project: { id: projectId } as Project }),
    }),
  ).pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-bots-mcp-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
};

const newWorld = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-mcp-" });
  return {
    database: path.join(directory, "bots.sqlite"),
    sends: [],
    botThreads: new Map(),
    running: new Set(),
    wait: { status: "completed", timedOut: false },
    reply: "Kai here.",
  } as World;
});

/** Calls each tool in one environment, as one MCP session would. */
const session = (world: World, caller: Caller) =>
  Effect.gen(function* () {
    const dependencies = harness(world, caller);
    const toolkit = yield* BotsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(BotsHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const context = yield* Layer.build(dependencies);
    const call = (name: keyof typeof BotsToolkit.tools, params: object) =>
      toolkit.handle(name as never, params as never).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map(
          (parts) => parts.at(-1)?.result as unknown as Record<string, unknown> & { code?: string },
        ),
        Effect.provide(context),
      );
    return { call, context };
  });

it.layer(NodeServices.layer)("bot MCP tools", (it) => {
  it.effect("lists created bots with model, Character Mode, status and chat thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const { call } = yield* session(world, { kind: "client", access: "full-access" });
        expect(
          yield* call("t3_bot_create", { name: "Lumi", characterMode: true, character: "lumi" }),
        ).toMatchObject({ handle: "lumi", characterMode: true });
        yield* call("t3_bot_create", { name: "Kai", characterMode: true, character: "kai" });
        const first = (yield* call("t3_bot_list", {})) as { bots: Array<Record<string, unknown>> };
        expect(first.bots.map((bot) => bot.handle).toSorted()).toEqual(["kai", "lumi"]);
        const lumi = first.bots.find((bot) => bot.handle === "lumi")!;
        expect(lumi).toMatchObject({
          name: "Lumi",
          main: false,
          characterMode: true,
          pet: true,
          status: "idle",
          threadId: `bot-main:${lumi.id as string}`,
        });
        expect(lumi.effectiveModel).toHaveProperty("instanceId");

        world.running.add(`bot-main:${lumi.id as string}`);
        const read = (yield* call("t3_bot_list", { bot: "@lumi", messages: 2 })) as {
          bots: Array<Record<string, unknown>>;
          messages: Array<{ type: string; text: string }>;
        };
        expect(read.bots).toHaveLength(1);
        expect(read.bots[0]).toMatchObject({ handle: "lumi", status: "working" });
        // Oldest first.
        expect(read.messages.map((message) => message.text)).toEqual(["Hello", "Hi there."]);
        expect(read.messages[0]).toMatchObject({
          creationSource: "mcp",
          senderThreadId: "coordinator",
        });

        expect(yield* call("t3_bot_list", { bot: "nobody" })).toMatchObject({
          code: "invalid_request",
        });
      }),
    ),
  );

  it.effect("messages a bot as the agent, queued, and waits for its reply on request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const { call } = yield* session(world, { kind: "client", access: "full-access" });
        yield* call("t3_bot_create", { name: "Kai", characterMode: true, character: "kai" });
        const sent = yield* call("t3_bot_send", { bot: "Kai", message: "Hello Kai" });
        expect(sent).toMatchObject({ status: "sent", reply: null, bot: { handle: "kai" } });
        expect(world.sends[0]).toMatchObject({ message: "Hello Kai", mode: "queue" });
        expect(String(world.sends[0]?.threadId)).toMatch(/^bot-main:/u);

        const replied = yield* call("t3_bot_send", { bot: "kai", message: "Hi", waitSeconds: 5 });
        expect(replied).toMatchObject({ status: "replied", reply: "Kai here." });

        world.wait = { status: "running", timedOut: true };
        expect(
          yield* call("t3_bot_send", { bot: "kai", message: "Again", waitSeconds: 1 }),
        ).toMatchObject({ status: "timed_out", reply: null });

        world.wait = { status: "failed", timedOut: false };
        expect(
          yield* call("t3_bot_send", { bot: "kai", message: "Again", waitSeconds: 1 }),
        ).toMatchObject({ status: "failed" });
      }),
    ),
  );

  it.effect("refuses a send past the bot's daily cap, before anything is sent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const { call, context } = yield* session(world, { kind: "client", access: "full-access" });
        yield* call("t3_bot_create", { name: "Kai", characterMode: true, character: "kai" });
        const store = yield* Effect.provide(BotStore.BotStore, context);
        const kai = (yield* store.getByHandle("kai"))!;
        yield* store.update(kai.id, { dailyTokenCap: 10 });
        yield* store.writeJsonSetting(capSpentKey(kai.id, usageDay(yield* DateTime.now)), true);
        expect(yield* call("t3_bot_send", { bot: "kai", message: "Hi" })).toMatchObject({
          code: "capability_denied",
        });
        expect(world.sends).toHaveLength(0);
      }),
    ),
  );

  it.effect("a bot's own thread keeps message_bot's rules", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const setup = yield* session(world, { kind: "client", access: "full-access" });
        yield* setup.call("t3_bot_create", {
          name: "Lumi",
          characterMode: true,
          character: "lumi",
        });
        const listed = (yield* setup.call("t3_bot_list", {})) as {
          bots: Array<{ handle: string; threadId: string }>;
        };
        const lumiThread = listed.bots.find((bot) => bot.handle === "lumi")!.threadId;
        const { call } = yield* session(world, { kind: "bot", threadId: lumiThread });
        expect(yield* call("t3_bot_send", { bot: "lumi", message: "Me?" })).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("can't message itself"),
        });
      }),
    ),
  );

  it.effect("creates a bot and updates its settings", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const { call } = yield* session(world, { kind: "client", access: "full-access" });
        const created = yield* call("t3_bot_create", { name: "Nova", shape: "cloud" });
        expect(created).toMatchObject({
          handle: "nova",
          name: "Nova",
          main: false,
          look: { shape: "cloud" },
        });

        const updated = yield* call("t3_bot_update", {
          bot: "nova",
          characterMode: true,
          preferredModel: { instanceId: "codex", model: "gpt-6.2" },
          dailyTokenCap: 5000,
          main: true,
        });
        expect(updated).toMatchObject({
          characterMode: true,
          pet: true,
          main: true,
          dailyTokenCap: 5000,
          preferredModel: { instanceId: "codex", model: "gpt-6.2" },
        });
        const bots = (yield* call("t3_bot_list", {})) as {
          bots: Array<{ handle: string; main: boolean }>;
        };
        expect(bots.bots.filter((bot) => bot.main).map((bot) => bot.handle)).toEqual(["nova"]);

        expect(
          yield* call("t3_bot_update", { bot: "nova", pet: false, preferredModel: null }),
        ).toMatchObject({ characterMode: true, pet: false, preferredModel: null });
        expect(yield* call("t3_bot_update", { bot: "nova", dailyTokenCap: -1 })).toMatchObject({
          code: "invalid_request",
        });
        expect(yield* call("t3_bot_create", { name: "Bad", character: "kai" })).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("characterMode"),
        });

        const asBot = yield* session(world, {
          kind: "bot",
          threadId: created.threadId as string,
        });
        const byBot = yield* asBot.call("t3_bot_create", {
          name: "Scout",
          characterMode: true,
          character: "lumi",
        });
        expect(byBot).toMatchObject({
          handle: "scout",
          name: "Scout",
          character: "lumi",
          characterMode: true,
          threadId: `bot-main:${byBot.id}`,
          projectId: `bot-project:${byBot.id}`,
        });

        const limitedBot = yield* session(world, {
          kind: "bot",
          threadId: created.threadId as string,
          runtimeMode: "approval-required",
        });
        expect(yield* limitedBot.call("t3_bot_create", { name: "Denied" })).toMatchObject({
          code: "capability_denied",
        });
        expect(world.botThreads.size).toBe(2);
      }),
    ),
  );

  it.effect("reads need orchestration access; changes need write or full access", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const world = yield* newWorld;
        const none = yield* session(world, { kind: "no-orchestration" });
        expect(yield* none.call("t3_bot_list", {})).toMatchObject({ code: "capability_denied" });

        const readOnly = yield* session(world, { kind: "client", access: "read-only" });
        expect(yield* readOnly.call("t3_bot_list", {})).toHaveProperty("bots");
        for (const [tool, params] of [
          ["t3_bot_send", { bot: "kai", message: "Hi" }],
          ["t3_bot_create", { name: "Nova" }],
          ["t3_bot_update", { bot: "kai", characterMode: true }],
        ] as const) {
          expect(yield* readOnly.call(tool, params)).toMatchObject({ code: "capability_denied" });
        }
        expect(world.sends).toHaveLength(0);

        // Changing bots is changing the environment: it needs full access, like projects.
        const limited = yield* session(world, { kind: "client", access: "approval-required" });
        expect(yield* limited.call("t3_bot_create", { name: "Nova" })).toHaveProperty("code");
        expect(
          yield* limited.call("t3_bot_update", { bot: "kai", characterMode: true }),
        ).toHaveProperty("code");
      }),
    ),
  );
});
