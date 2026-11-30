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
import type { BotSettingsPatch } from "@t3tools/bots/settings";
import { botMemory, SEEDED_BOTS, type SeededBot } from "./mainBot.ts";

const databasePath = (baseDir: string, join: (left: string, ...rest: string[]) => string) =>
  join(baseDir, "bots", "bots.sqlite");

export const mainThreadSettingKey = (botId: string) => `main-thread:${botId}`;

const ensureSeededBot = Effect.fn("BotRuntime.ensureSeededBot")(function* (seed: SeededBot) {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const existing = yield* store.getByHandle(seed.handle);
  if (existing !== null) return existing;
  const root = path.join(config.baseDir, "bots", seed.handle);
  const bot = yield* store.create({
    handle: seed.handle,
    name: seed.name,
    rolePrompt: seed.rolePrompt,
    main: seed.main,
    character: seed.character,
    memoryRoot: root,
    dailyTokenCap: null,
    sealed: false,
  });
  yield* memory.write(bot, "IDENTITY.md", seed.rolePrompt);
  yield* memory.write(bot, "AGENTS.md", seed.rolePrompt);
  yield* memory.write(bot, "MEMORY.md", botMemory);
  yield* memory.write(
    bot,
    "playbooks/morning.md",
    "# Morning\n\nOne useful sentence about yesterday. Do not start coding.\n",
  );
  return bot;
});

/** Lumi, the main bot. */
const ensureMainBot = () => ensureSeededBot(SEEDED_BOTS[0]);

/** Every seeded bot (Lumi, then Kai). */
export const ensureSeededBots = Effect.fn("BotRuntime.ensureSeededBots")(function* () {
  const bots: BotStore.StoredBot[] = [];
  for (const seed of SEEDED_BOTS) bots.push(yield* ensureSeededBot(seed));
  return bots;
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
 * Creates a bot's own thread when none is tagged with its id. The command id is
 * stable, so a second start replays the same `thread.create` instead of
 * adding another thread.
 */
const ensureBotThread = Effect.fn("BotRuntime.ensureBotThread")(function* (
  bot: BotStore.StoredBot,
) {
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

/** Lumi's thread. */
export const ensureMainThread = Effect.fn("BotRuntime.ensureMainThread")(function* () {
  return yield* ensureBotThread(yield* ensureMainBot());
});

/**
 * Starts another thread for a bot, in the bot's project and on its model. The
 * bot's own thread is created first when it is missing.
 */
export const createBotThread = Effect.fn("BotRuntime.createBotThread")(function* (
  bot: BotStore.StoredBot,
) {
  const mainThreadId = yield* ensureBotThread(bot);
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const mainThread = yield* orchestrator.findThread(mainThreadId);
  if (mainThread === null) return yield* Effect.die(`${bot.name}'s thread is missing.`);
  const settings = yield* settingsService.getSettings;
  const stamp = yield* Clock.currentTimeMillis;
  const threadId = ThreadId.make(`bot-thread:${bot.id}:${stamp}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`bot-thread:${bot.id}:${stamp}`),
    threadId,
    projectId: mainThread.projectId,
    title: `${bot.name} chat`,
    managedByBotId: bot.id,
    modelSelection: yield* botModelSelection(bot, settings),
    runtimeMode: settings.defaultRuntimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "server",
  });
  return threadId;
});

/** Seeds every bot and gives each its own thread. One bot failing does not stop the rest. */
export const ensureSeededThreads = Effect.fn("BotRuntime.ensureSeededThreads")(function* () {
  const bots = yield* ensureSeededBots();
  for (const bot of bots) {
    yield* ensureBotThread(bot).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning(`${bot.name}'s thread was not created.`, { cause }),
      ),
      Effect.ignore,
    );
  }
});

/**
 * Applies a settings patch. A new preferred model also switches the bot's own
 * thread, so the next turn there runs on it; clearing it leaves the thread on
 * its current model.
 */
export const updateBotSettings = Effect.fn("BotRuntime.updateBotSettings")(function* (
  bot: BotStore.StoredBot,
  patch: BotSettingsPatch,
) {
  const store = yield* BotStore.BotStore;
  const updated = yield* store.update(bot.id, patch);
  if (updated === null) return null;
  if (patch.main === true) {
    for (const other of yield* store.list()) {
      if (other.id !== bot.id && other.main) yield* store.update(other.id, { main: false });
    }
  }
  const preferred = patch.preferredModel;
  if (preferred !== undefined && preferred !== null) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = yield* orchestrator.findManagedBotThreadId(bot.id);
    if (threadId !== null) {
      const stamp = yield* Clock.currentTimeMillis;
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`bot-model:${bot.id}:${stamp}`),
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make(preferred.instanceId),
          model: preferred.model,
        },
      });
    }
  }
  return updated;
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

/** Seeds the bots and their threads when the process starts. A failure here does not stop the server. */
export const startupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* ensureSeededThreads().pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("The bots' threads were not created.", { cause }),
      ),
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
