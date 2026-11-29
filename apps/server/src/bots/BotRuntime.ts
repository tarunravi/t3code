import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type ServerSettings as ServerSettingsShape,
} from "@t3tools/contracts";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import { recordCompletedTurn } from "./BotUsage.ts";
import type { TurnTokenCounts } from "@t3tools/bots/policy";
import { LUMI_HANDLE, lumiMemory, lumiRolePrompt } from "./mainBot.ts";

const databasePath = (baseDir: string, join: (left: string, ...rest: string[]) => string) =>
  join(baseDir, "bots", "bots.sqlite");

export const mainThreadSettingKey = (botId: string) => `main-thread:${botId}`;

export const ensureMainBot = Effect.fn("BotRuntime.ensureMainBot")(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const existing = yield* store.getByHandle(LUMI_HANDLE);
  if (existing !== null) return existing;
  const root = path.join(config.baseDir, "bots", LUMI_HANDLE);
  const bot = yield* store.create({
    handle: LUMI_HANDLE,
    name: "Lumi",
    rolePrompt: lumiRolePrompt,
    main: true,
    character: "lumi",
    memoryRoot: root,
    dailyTokenCap: null,
    sealed: false,
  });
  yield* memory.write(bot, "IDENTITY.md", lumiRolePrompt);
  yield* memory.write(bot, "AGENTS.md", lumiRolePrompt);
  yield* memory.write(bot, "MEMORY.md", lumiMemory);
  yield* memory.write(
    bot,
    "playbooks/morning.md",
    "# Morning\n\nOne useful sentence about yesterday. Do not start coding.\n",
  );
  return bot;
});

/**
 * The bot's own `preferredModel` wins. Otherwise the server default, swapped for
 * the fallback selection when the default provider's usage window is spent, the
 * same rule the composer uses for a new thread. The text-generation selection
 * is the last resort. A missing provider registry only skips the fallback check.
 */
export const botModelSelection = Effect.fn("BotRuntime.botModelSelection")(function* (
  bot: Pick<BotStore.StoredBot, "preferredModel">,
  settings: Pick<
    ServerSettingsShape,
    "defaultModelSelection" | "fallbackModelSelection" | "textGenerationModelSelection"
  >,
) {
  if (bot.preferredModel !== null) {
    return {
      instanceId: ProviderInstanceId.make(bot.preferredModel.instanceId),
      model: bot.preferredModel.model,
    } satisfies ModelSelection;
  }
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const providers = registry._tag === "None" ? [] : yield* registry.value.getProviders;
  const resolved = resolveNewThreadModelSelection({
    defaultSelection: settings.defaultModelSelection,
    fallbackSelection: settings.fallbackModelSelection,
    providers,
    now: DateTime.toEpochMillis(yield* DateTime.now),
  }).selection;
  return resolved ?? settings.textGenerationModelSelection;
});

const rememberThread = Effect.fn("BotRuntime.rememberThread")(function* (
  bot: BotStore.StoredBot,
  threadId: ThreadId,
  projectId?: ProjectId,
) {
  const store = yield* BotStore.BotStore;
  yield* store.writeJsonSetting(mainThreadSettingKey(bot.id), threadId);
  const patch: Partial<Pick<BotStore.StoredBot, "mainThreadId" | "projectId">> = {
    ...(bot.mainThreadId === threadId ? {} : { mainThreadId: threadId }),
    ...(projectId === undefined || bot.projectId === projectId ? {} : { projectId }),
  };
  if (patch.mainThreadId === undefined && patch.projectId === undefined) return;
  yield* store.update(bot.id, patch);
});

/**
 * Creates Lumi's thread when none is tagged with her id. The command id is
 * stable, so a second start replays the same `thread.create` instead of
 * adding another thread.
 */
export const ensureMainThread = Effect.fn("BotRuntime.ensureMainThread")(function* () {
  const bot = yield* ensureMainBot();
  const store = yield* BotStore.BotStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const existing = yield* orchestrator.findManagedBotThreadId(bot.id);
  if (existing !== null) {
    yield* rememberThread(bot, existing);
    return existing;
  }

  const projectId = ProjectId.make(bot.projectId ?? `bot-project:${bot.id}`);
  const bootstrapped = yield* projects.bootstrap({
    commandId: CommandId.make(`bot-project:${bot.id}`),
    projectId,
    title: bot.name,
    workspaceRoot: bot.memoryRoot,
    createWorkspaceRootIfMissing: true,
  });
  const settings = yield* settingsService.getSettings;
  const modelSelection = yield* botModelSelection(bot, settings);
  const threadId = ThreadId.make(`bot-main:${bot.id}`);
  const command = {
    type: "thread.create" as const,
    commandId: CommandId.make(`bot-main-thread:${bot.id}`),
    threadId,
    projectId: bootstrapped.project.id,
    title: bot.name,
    managedByBotId: bot.id,
    modelSelection,
    runtimeMode: settings.defaultRuntimeMode,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    createdBy: "system" as const,
    creationSource: "server" as const,
  };
  const dispatched = yield* orchestrator.dispatch(command).pipe(
    Effect.catchTags({
      OrchestratorThreadAlreadyExistsError: () => Effect.succeed(null),
    }),
  );
  const stored = dispatched === null ? null : yield* orchestrator.findThread(threadId);
  const reusable = stored !== null && stored.deletedAt === null && stored.managedByBotId === bot.id;
  const createdId = reusable
    ? threadId
    : ThreadId.make(`bot-main:${bot.id}:${yield* Clock.currentTimeMillis}`);
  if (!reusable) {
    yield* orchestrator.dispatch({
      ...command,
      threadId: createdId,
      commandId: CommandId.make(`bot-main-thread:${createdId}`),
    });
  }
  const current = (yield* store.get(bot.id)) ?? bot;
  yield* rememberThread(current, createdId, bootstrapped.project.id);
  return createdId;
});

type ProviderTurnPayload = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "provider-turn.updated" }
>["payload"];

/**
 * The provider's per-turn counters win (`turnTokenUsage`, what the turn actually
 * spent). ACP agents such as Grok report only those. Without them, the
 * context snapshot on the turn (`tokenUsage`) is used as before.
 */
export function billableTurnUsage(turn: ProviderTurnPayload): TurnTokenCounts | null {
  const perTurn = turn.turnTokenUsage;
  if (
    perTurn !== undefined &&
    perTurn.usageStatus !== "unavailable" &&
    perTurn.inputTokens !== undefined &&
    perTurn.outputTokens !== undefined
  ) {
    return {
      usedTokens: turn.tokenUsage?.usedTokens ?? perTurn.inputTokens + perTurn.outputTokens,
      inputTokens: perTurn.inputTokens,
      outputTokens: perTurn.outputTokens,
    };
  }
  const usage = turn.tokenUsage;
  if (usage === undefined) return null;
  return {
    usedTokens: usage.usedTokens,
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
  };
}

const billTurn = Effect.fn("BotRuntime.billTurn")(function* (
  event: Extract<OrchestrationV2DomainEvent, { readonly type: "provider-turn.updated" }>,
) {
  const turn = event.payload;
  if (turn.status !== "completed") return;
  const tokenUsage = billableTurnUsage(turn);
  if (tokenUsage === null) return;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const shell = yield* orchestrator.getThreadShell(event.threadId);
  if (shell === null || shell.deletedAt !== null) return;
  const botId = shell.managedByBotId;
  if (botId === undefined) return;
  yield* recordCompletedTurn({
    botId,
    threadId: event.threadId,
    turnId: turn.id,
    tokenUsage,
  });
});

const observeCompletedTurns = Effect.fn("BotRuntime.observeCompletedTurns")(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "provider-turn.updated"
        ? billTurn(event).pipe(
            Effect.tapCause((cause) =>
              Effect.logWarning("Could not record bot token use.", { cause }),
            ),
            Effect.ignore,
          )
        : Effect.void,
    ).pipe(
      Effect.tapCause((cause) => Effect.logWarning("The bot token listener stopped.", { cause })),
      Effect.ignore,
    ),
  );
});

/** Seeds Lumi and her thread when the process starts. A failure here does not stop the server. */
export const startupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* ensureMainThread().pipe(
      Effect.tapCause((cause) => Effect.logWarning("Lumi's thread was not created.", { cause })),
      Effect.ignore,
    );
    yield* observeCompletedTurns();
  }),
);

const databaseLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return BotDatabase.layerAt(databasePath(config.baseDir, path.join));
  }),
);

const storeLayer = BotStore.layer.pipe(Layer.provide(databaseLayer));

export const layer = Layer.mergeAll(
  storeLayer,
  BotMemory.layer,
  BotTurnContext.layer.pipe(Layer.provide(Layer.mergeAll(storeLayer, BotMemory.layer))),
);
