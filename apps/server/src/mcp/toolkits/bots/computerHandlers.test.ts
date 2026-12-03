import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as BotDatabase from "../../../bots/BotDatabase.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as BotComputerService from "../../../bots/computer/BotComputerService.ts";
import * as CuaSpaceAdapter from "../../../bots/computer/CuaSpaceAdapter.ts";
import * as FakeCuaSpaceAdapter from "../../../bots/computer/FakeCuaSpaceAdapter.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as BotComputerHandlers from "./computerHandlers.ts";
import { BotComputerToolkit } from "./computerTools.ts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");

type Caller =
  | { readonly kind: "bot"; readonly threadId: string; readonly subagent?: boolean }
  | { readonly kind: "client" };

/** Builds the world: real store + fake adapter + mocked threads + a live service. */
const world = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-computer-mcp-" });
  const fake = yield* FakeCuaSpaceAdapter.make;
  const storeLayer = BotStore.layer.pipe(
    Layer.provide(BotDatabase.layerAt(path.join(root, "bots.sqlite"))),
  );
  const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed({
        id: threadId,
        projectId: "bot-project",
        deletedAt: null,
        archivedAt: null,
        providerInstanceId: CLAUDE,
        activeRunId: "run-1",
        pendingBackgroundTasks: [],
        runtimeMode: "full-access",
        interactionMode: "default",
      } as never),
    sendToThread: () => Effect.succeed({ status: "queued" } as never),
  });
  const depsLayer = Layer.mergeAll(
    storeLayer,
    Layer.succeed(CuaSpaceAdapter.CuaSpaceAdapter, fake.service),
    threadsLayer,
  );
  const deps = yield* Layer.build(
    Layer.mergeAll(depsLayer, BotComputerService.layer.pipe(Layer.provide(depsLayer))),
  );
  const store = Context.get(deps, BotStore.BotStore);
  const bot = yield* store.create({
    handle: "kai",
    name: "Kai",
    rolePrompt: "test",
    main: false,
    character: "kai",
    memoryRoot: path.join(root, "kai"),
  });
  const threadId = `bot-main:${bot.id}`;
  yield* store.update(bot.id, { mainThreadId: ThreadId.make(threadId) });
  return { deps, store, threadId };
});

const scopeFor = (caller: Caller): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "test",
  issuedAt: 0,
  capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration", "bot"]),
  thread:
    caller.kind === "bot"
      ? {
          threadId: ThreadId.make(caller.threadId),
          providerSessionId: "session",
          providerInstanceId: CLAUDE,
          ...(caller.subagent === true ? { subagent: true } : {}),
        }
      : undefined,
  client:
    caller.kind === "client"
      ? { sessionId: "s1", label: "test", access: "full-access" }
      : undefined,
});

type DepsContext = Context.Context<
  | BotStore.BotStore
  | BotComputerService.BotComputerService
  | ThreadManagementService.ThreadManagementService
>;

const session = Effect.fn("botComputerTestSession")(function* (
  w: { readonly deps: DepsContext },
  caller: Caller,
) {
  const dependencies = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, scopeFor(caller)),
    Layer.succeed(BotStore.BotStore, Context.get(w.deps, BotStore.BotStore)),
    Layer.succeed(
      BotComputerService.BotComputerService,
      Context.get(w.deps, BotComputerService.BotComputerService),
    ),
    Layer.succeed(
      ThreadManagementService.ThreadManagementService,
      Context.get(w.deps, ThreadManagementService.ThreadManagementService),
    ),
  );
  const toolkit = yield* BotComputerToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BotComputerHandlers.layer).pipe(
        Layer.provide(dependencies),
      ),
    ),
  );
  const context = yield* Layer.build(dependencies);
  const call = (name: keyof typeof BotComputerToolkit.tools, params: object) =>
    toolkit.handle(name as never, params as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (parts) => parts.at(-1)?.result as unknown as Record<string, unknown> & { code?: string },
      ),
      Effect.provide(context),
    );
  return { call };
});

it.layer(NodeServices.layer)("bot computer MCP tools", (it) => {
  it("bot_computer_attach drops the operator-only target/image/network params", () => {
    // Cloud spend and host:<machine> lateral movement stay operator-only:
    // the model-facing schema must not carry them at all.
    const params = BotComputerToolkit.tools.bot_computer_attach.parametersSchema;
    expect(Object.keys(params.fields)).not.toContain("target");
    expect(Object.keys(params.fields)).not.toContain("image");
    expect(Object.keys(params.fields)).not.toContain("network");

    const decoded = Schema.decodeUnknownExit(params)({
      spaceId: "local:x",
      target: "aws",
      image: "img",
      network: "none",
    });
    expect(Exit.isSuccess(decoded)).toBe(true);
    if (Exit.isSuccess(decoded)) {
      expect(decoded.value).toEqual({ spaceId: "local:x" });
    }
  });

  it.effect("a bot's own thread attaches, observes state, and acts", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const { call } = yield* session(w, { kind: "bot", threadId: w.threadId });

        const detached = (yield* call("bot_computer_status", {})) as { controlState: string };
        expect(detached.controlState).toBe("detached");

        const attached = (yield* call("bot_computer_attach", {})) as {
          controlState: string;
          space: { id: string } | null;
        };
        expect(attached.controlState).toBe("ready");
        expect(attached.space).not.toBeNull();

        const acted = (yield* call("bot_computer_act", {
          actions: [{ type: "key", key: "enter" }],
        })) as { results: Array<{ ok: boolean }> };
        expect(acted.results[0]?.ok).toBe(true);

        const takeover = (yield* call("bot_computer_request_takeover", {
          kind: "captcha",
          reason: "prove you are human",
        })) as { controlState: string };
        expect(takeover.controlState).toBe("awaiting_help");
      }),
    ),
  );

  it.effect("denies clients and subagent threads; the gate is the bot's own thread", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const w = yield* world;
        const client = yield* session(w, { kind: "client" });
        expect(yield* client.call("bot_computer_status", {})).toMatchObject({
          code: "thread_credential_required",
        });

        const subagent = yield* session(w, {
          kind: "bot",
          threadId: w.threadId,
          subagent: true,
        });
        expect(yield* subagent.call("bot_computer_status", {})).toMatchObject({
          code: "capability_denied",
        });
        expect(yield* subagent.call("bot_computer_attach", {})).toMatchObject({
          code: "capability_denied",
        });

        // A thread that is not this bot's own thread also fails.
        const stranger = yield* session(w, { kind: "bot", threadId: "bot-main:someone-else" });
        expect(yield* stranger.call("bot_computer_status", {})).toMatchObject({
          code: "capability_denied",
        });
      }),
    ),
  );
});
