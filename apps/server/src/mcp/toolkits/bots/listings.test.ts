import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadResult,
  type Project as ProjectRecord,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { AiError } from "effect/ai";

import * as BotStore from "../../../bots/BotStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as OrchestratorHandlers from "../orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../orchestrator/tools.ts";
import * as ProjectHandlers from "../project/handlers.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { botIdIn, botIdOfThread, keeps } from "./ownership.ts";

const KAI = "6f0c1d8e-0000-4000-8000-00000000000a";
const GONE = "6f0c1d8e-0000-4000-8000-00000000000f";

const THREADS = [
  { id: "thread-plain", projectId: "project-app" },
  { id: `bot-main:${KAI}`, projectId: `bot-project:${KAI}` },
  { id: `bot-thread:${KAI}:1700000000000`, projectId: `bot-project:${KAI}` },
  // An archived bot's chat is still a bot chat.
  { id: `bot-main:${GONE}`, projectId: `bot-project:${GONE}` },
] as const;

const PROJECTS = ["project-app", `bot-project:${KAI}`];

const AT = "2026-11-30T00:00:00.000Z";
const threadFields = (thread: { readonly id: string; readonly projectId: string }) => ({
  threadId: thread.id,
  projectId: thread.projectId,
  title: thread.id,
  createdBy: "user",
  creationSource: "server",
  status: "idle",
  latestRunId: null,
  providerInstanceId: "claudeAgent",
  model: "claude-opus-5-5",
  runtimeMode: "full-access",
  interactionMode: "default",
  linkedPullRequest: null,
  settled: false,
  settledAt: null,
  snoozed: false,
  snoozedUntil: null,
  parentThreadId: null,
  relationshipToParent: null,
  itemCount: 0,
  createdAt: AT,
  updatedAt: AT,
});

it("reads the bot id from a bot's thread and project ids", () => {
  expect(botIdIn(`bot-project:${KAI}`)).toBe(KAI);
  expect(botIdIn(`bot-main:${KAI}`)).toBe(KAI);
  expect(botIdIn(`bot-main:${KAI}:1700000000000`)).toBe(KAI);
  expect(botIdIn(`bot-thread:${KAI}:1700000000000`)).toBe(KAI);
  expect(botIdIn("project-app")).toBeNull();
  expect(botIdIn("bot-project:")).toBeNull();
  // A helper a bot delegated to lives in the bot's project.
  expect(botIdOfThread({ id: "child-1", projectId: `bot-project:${KAI}` })).toBe(KAI);
  expect(keeps(undefined, KAI) && keeps("include", null)).toBe(true);
  expect([keeps("exclude", KAI), keeps("exclude", null)]).toEqual([false, true]);
  expect([keeps("only", KAI), keeps("only", null)]).toEqual([true, false]);
});

const dependencies = Layer.mergeAll(
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment"),
    requestNamespace: "test",
    issuedAt: 0,
    capabilities: new Set(["orchestration" as const]),
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access: "full-access" },
  }),
  Layer.mock(BotStore.BotStore)({
    get: (id) =>
      Effect.succeed(
        id === KAI ? ({ id: BotId.make(KAI), handle: "kai", name: "Kai" } as never) : null,
      ),
  }),
  Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
    listThreads: (_scope, _input, keep) => {
      const threads = THREADS.filter(
        (thread) =>
          keep === undefined ||
          keep({ id: ThreadId.make(thread.id), projectId: ProjectId.make(thread.projectId) }),
      ).map(threadFields);
      return Effect.succeed({
        projectId: null,
        currentThreadId: null,
        threads,
        nextCursor: null,
        total: threads.length,
      } as unknown as OrchestratorMcpThreadListResult);
    },
    readThread: (_scope, input) =>
      Effect.succeed({
        thread: {
          ...threadFields(THREADS.find((thread) => thread.id === input.threadId)!),
          activeRunId: null,
          titleRegeneration: null,
          branch: null,
          worktreePath: null,
          runCount: 0,
          pendingRequestCount: 0,
          archived: false,
        },
        recentRuns: [],
        items: [],
        nextPosition: null,
        hasMore: false,
      } as unknown as OrchestratorMcpThreadReadResult),
  }),
  Layer.mock(ProjectService.ProjectService)({
    listPage: ({ keep }) =>
      Effect.succeed({
        projects: PROJECTS.filter((id) => keep === undefined || keep(ProjectId.make(id))).map(
          (id) =>
            ({
              id: ProjectId.make(id),
              title: id,
              workspaceRoot: `/projects/${id}`,
              defaultModelSelection: null,
              scripts: [],
              createdAt: AT,
              updatedAt: AT,
              deletedAt: null,
            }) as unknown as ProjectRecord,
        ),
        nextCursor: null,
      }),
  }),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(NodeServices.layer));

const handle = <Toolkit extends { handle: (name: never, params: never) => unknown }>(
  toolkit: Toolkit,
  name: string,
  params: object,
) =>
  (
    toolkit.handle(name as never, params as never) as Effect.Effect<
      Stream.Stream<{ readonly result: unknown }, AiError.AiError, never>,
      AiError.AiError,
      never
    >
  ).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
  );

it.effect("t3_thread_list and t3_thread_read mark bot chats and filter them", () =>
  Effect.gen(function* () {
    const toolkit = yield* OrchestratorToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer).pipe(
          Layer.provide(dependencies),
        ),
      ),
    );
    const list = (bots?: string) =>
      handle(toolkit, "t3_thread_list", {
        allProjects: true,
        ...(bots === undefined ? {} : { bots }),
      }).pipe(Effect.map((result) => result.threads as Array<{ threadId: string; bot?: unknown }>));

    const all = yield* list();
    expect(all.map((thread) => [thread.threadId, thread.bot])).toEqual([
      ["thread-plain", undefined],
      [`bot-main:${KAI}`, { id: KAI, handle: "kai", name: "Kai" }],
      [`bot-thread:${KAI}:1700000000000`, { id: KAI, handle: "kai", name: "Kai" }],
      [`bot-main:${GONE}`, { id: GONE, handle: GONE, name: GONE }],
    ]);
    expect((yield* list("exclude")).map((thread) => thread.threadId)).toEqual(["thread-plain"]);
    expect((yield* list("only")).map((thread) => thread.threadId)).toHaveLength(3);

    const read = yield* handle(toolkit, "t3_thread_read", { threadId: `bot-main:${KAI}` });
    expect(read.thread).toMatchObject({ bot: { handle: "kai" } });
    const plain = yield* handle(toolkit, "t3_thread_read", { threadId: "thread-plain" });
    expect(plain.thread).not.toHaveProperty("bot");
  }).pipe(Effect.provide(dependencies)),
);

it.effect("t3_project_list marks a bot's project and filters it", () =>
  Effect.gen(function* () {
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const list = (bots?: string) =>
      handle(toolkit, "t3_project_list", bots === undefined ? {} : { bots }).pipe(
        Effect.map((result) => result.projects as Array<{ id: string; bot?: unknown }>),
      );
    expect((yield* list()).map((project) => [project.id, project.bot])).toEqual([
      ["project-app", undefined],
      [`bot-project:${KAI}`, { id: KAI, handle: "kai", name: "Kai" }],
    ]);
    expect((yield* list("exclude")).map((project) => project.id)).toEqual(["project-app"]);
    expect((yield* list("only")).map((project) => project.id)).toEqual([`bot-project:${KAI}`]);
  }).pipe(Effect.provide(dependencies)),
);
