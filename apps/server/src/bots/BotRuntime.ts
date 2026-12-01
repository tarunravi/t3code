import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  isProviderAvailable,
  isAccountPoolEnabled,
  modelAccountRoute,
  multiAccountDriverOf,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
  type ServerSettings as ServerSettingsShape,
} from "@t3tools/contracts";
import { providerOffersModel } from "@t3tools/shared/accountPooling";
import { exhaustedUsageWindow, resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  pickModelAccount,
  type ModelAccountRoutingSettings,
} from "../orchestration-v2/modelAccountRouting.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { DEV_REPLAY_INSTANCE_ID } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import { abandonInterruptedMessages } from "./BotMessaging.ts";
import { BOT_T3_DELEGATION_TOOLS, CLAUDE_NATIVE_DELEGATION_TOOLS } from "./botToolPolicy.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import { recordCompletedTurn } from "./BotUsage.ts";
import type { TurnTokenCounts } from "@t3tools/bots/policy";
import { normalizeColor, normalizeShape } from "@t3tools/bots/look";
import { handleFromName, type BotSettingsPatch, type NewBotInput } from "@t3tools/bots/settings";
import { botMemory, LEGACY_SEEDED_BOT_MODEL, rolePromptForCharacter } from "./mainBot.ts";

const databasePath = (baseDir: string, join: (left: string, ...rest: string[]) => string) =>
  join(baseDir, "bots", "bots.sqlite");

export const mainThreadSettingKey = (botId: string) => `main-thread:${botId}`;

const writeStarterMemory = Effect.fn("BotRuntime.writeStarterMemory")(function* (
  bot: BotStore.StoredBot,
) {
  const memory = yield* BotMemory.BotMemory;
  yield* memory.write(bot, "IDENTITY.md", bot.rolePrompt);
  yield* memory.write(bot, "AGENTS.md", bot.rolePrompt);
  yield* memory.write(bot, "MEMORY.md", botMemory);
  yield* memory.write(
    bot,
    "playbooks/morning.md",
    "# Morning\n\nOne useful sentence about yesterday. Do not start coding.\n",
  );
});

/** Set once a bot's seeded-model migration has run, so a later re-pick of the same model stays. */
export const seededModelMigrationKey = (botId: string) => `seeded-model-migration:${botId}`;
/** Set whenever the user saves a preferred model, so the migration never clears their pick. */
export const preferredModelEditedKey = (botId: string) => `preferred-model-edited:${botId}`;

/**
 * One time per seeded bot: older builds pinned Lumi and Kai to Grok 4.7. While
 * the bot still holds exactly that value and nothing records a user edit, the
 * pin is cleared so the bot follows Settings → Bots. A user who explicitly
 * re-picked Grok 4.7 on an older build is indistinguishable from the seed.
 */
const clearLegacySeededModel = Effect.fn("BotRuntime.clearLegacySeededModel")(function* (
  bot: BotStore.StoredBot,
) {
  if (bot.character === "custom" || bot.handle !== bot.character) return bot;
  const store = yield* BotStore.BotStore;
  if ((yield* store.readJsonSetting(seededModelMigrationKey(bot.id))) !== null) return bot;
  const edited = (yield* store.readJsonSetting(preferredModelEditedKey(bot.id))) !== null;
  const seeded =
    bot.preferredModel?.instanceId === LEGACY_SEEDED_BOT_MODEL.instanceId &&
    bot.preferredModel.model === LEGACY_SEEDED_BOT_MODEL.model;
  const cleared = seeded && !edited ? yield* store.update(bot.id, { preferredModel: null }) : null;
  yield* store.writeJsonSetting(
    seededModelMigrationKey(bot.id),
    cleared === null ? "kept" : "cleared",
  );
  if (cleared === null) return bot;
  yield* syncBotThreadModel(cleared).pipe(
    Effect.tapCause((cause) =>
      Effect.logWarning(`${bot.name}'s thread did not follow the bot defaults.`, { cause }),
    ),
    Effect.ignore,
  );
  yield* Effect.logInfo("Cleared a seeded bot's Grok pin; it follows the bot defaults now.", {
    bot: bot.handle,
  });
  return cleared;
});

/** A provider a new bot thread can run on right now. Dev servers' replay agent never counts. */
const usableProvider = (provider: ServerProvider) =>
  provider.instanceId !== DEV_REPLAY_INSTANCE_ID &&
  provider.enabled &&
  provider.installed &&
  provider.status === "ready" &&
  isProviderAvailable(provider) &&
  provider.auth.status !== "unauthenticated" &&
  provider.models.length > 0;

/**
 * The first usable provider, in registry order, on its default model: what a new
 * thread gets when no default model is set. Null when nothing is usable yet.
 */
export const firstUsableSelection = (
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null => {
  const provider = providers.find(usableProvider);
  if (provider === undefined) return null;
  const model =
    provider.models.find((entry) => entry.isDefault === true) ??
    provider.models.find((entry) => entry.isLegacy !== true) ??
    provider.models[0];
  return model === undefined ? null : { instanceId: provider.instanceId, model: model.slug };
};

/** A provider whose first check has not finished yet. */
const stillChecking = (providers: ReadonlyArray<ServerProvider>) =>
  providers.some(
    (entry) => !entry.installed && entry.status === "warning" && entry.auth.status === "unknown",
  );

const providerUsable = (providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) => {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return provider !== undefined && usableProvider(provider);
};

/** A usable provider whose usage window for this model is not used up. */
const selectionUsable = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  now: number,
) => {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return (
    provider !== undefined &&
    usableProvider(provider) &&
    !exhaustedUsageWindow(provider, now, selection.model)
  );
};

type BotModelSettingsInput = Pick<
  ServerSettingsShape,
  "bots" | "defaultModelSelection" | "fallbackModelSelection" | "textGenerationModelSelection"
> &
  ModelAccountRoutingSettings;

function resolveBotModelAccount(
  settings: BotModelSettingsInput,
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  now: number,
): ModelSelection | undefined {
  const driver = multiAccountDriverOf(settings, selection.instanceId);
  if (driver === undefined)
    return selectionUsable(providers, selection, now) ? selection : undefined;

  const compatibleAccounts = providers.filter(
    (account) => account.driver === driver && providerOffersModel(account, selection.model),
  );
  const pin = modelAccountRoute(settings, driver, selection.model);
  if (pin !== undefined && compatibleAccounts.some((account) => account.instanceId === pin)) {
    const pinned = { ...selection, instanceId: pin };
    return selectionUsable(providers, pinned, now) ? pinned : undefined;
  }

  const pooling = isAccountPoolEnabled(settings, driver);
  if (pooling) {
    const ranked = pickModelAccount({
      settings,
      projectId: null,
      driver,
      model: selection.model,
      requested: selection.instanceId,
      bound: null,
      limited: null,
      pool: { providers, cooldowns: new Map() },
      nowMs: now,
    });
    if (ranked.instanceId !== selection.instanceId) {
      return { ...selection, instanceId: ranked.instanceId };
    }
  }
  const accounts = compatibleAccounts.filter(usableProvider);
  const selectedAccount = accounts.find((account) => account.instanceId === selection.instanceId);
  if (selectedAccount === undefined && accounts.length > 0) {
    for (const account of accounts) {
      const candidate = { ...selection, instanceId: account.instanceId };
      if (selectionUsable(providers, candidate, now)) return candidate;
    }
  }
  return (compatibleAccounts.length === 0 || selectedAccount !== undefined) &&
    selectionUsable(providers, selection, now)
    ? selection
    : undefined;
}

/**
 * Order: the bot's `preferredModel`, the bot parent model, the first usable bot
 * fallback, the default new-thread selection, then the first usable provider. An
 * unusable or out-of-quota candidate gives way; before providers are checked, the first stands.
 */
export const resolveBotModelSelection = (input: {
  readonly bot: Pick<BotStore.StoredBot, "preferredModel">;
  readonly settings: BotModelSettingsInput;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
}): ModelSelection => {
  const { bot, settings, providers, now } = input;
  const candidates: ModelSelection[] = [
    ...(bot.preferredModel === null
      ? []
      : [
          {
            instanceId: ProviderInstanceId.make(bot.preferredModel.instanceId),
            model: bot.preferredModel.model,
          },
        ]),
    ...(settings.bots.parentModelSelection === null ? [] : [settings.bots.parentModelSelection]),
    ...settings.bots.fallbackModelSelections,
  ];
  const configuredDefault = resolveNewThreadModelSelection({
    defaultSelection: settings.defaultModelSelection,
    fallbackSelection: settings.fallbackModelSelection,
    providers,
    now,
  }).selection;
  // Without a configured default, a new thread starts on the first usable provider's default
  // model, not on the text-generation model.
  const defaultSelection =
    configuredDefault ?? firstUsableSelection(providers) ?? settings.textGenerationModelSelection;
  const first = candidates[0] ?? defaultSelection;
  if (providers.length === 0 || stillChecking(providers)) return first;
  for (const candidate of candidates) {
    const usable = resolveBotModelAccount(settings, providers, candidate, now);
    if (usable !== undefined) return usable;
  }
  const resolvedDefault = resolveBotModelAccount(settings, providers, defaultSelection, now);
  if (resolvedDefault !== undefined) return resolvedDefault;
  if (
    multiAccountDriverOf(settings, defaultSelection.instanceId) === undefined &&
    providerUsable(providers, defaultSelection)
  )
    return defaultSelection;
  return firstUsableSelection(providers) ?? first;
};

/** {@link resolveBotModelSelection} against the provider registry's current snapshot. */
export const botModelSelection = Effect.fn("BotRuntime.botModelSelection")(function* (
  bot: Pick<BotStore.StoredBot, "preferredModel">,
  settings: BotModelSettingsInput,
) {
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const providers = registry._tag === "None" ? [] : yield* registry.value.getProviders;
  return resolveBotModelSelection({
    bot,
    settings,
    providers,
    now: DateTime.toEpochMillis(yield* DateTime.now),
  });
});

/**
 * A bot thread created before any provider was usable (a fresh install's first
 * start) moves to a usable one, but only while it has never run and the bot has
 * no preferred model.
 */
const repairUnstartedThreadModel = Effect.fn("BotRuntime.repairUnstartedThreadModel")(function* (
  bot: BotStore.StoredBot,
  threadId: ThreadId,
) {
  if (bot.preferredModel !== null) return;
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  if (registry._tag === "None") return;
  const providers = yield* registry.value.getProviders;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const thread = yield* orchestrator.findThread(threadId);
  if (thread === null || thread.activeProviderThreadId !== null) return;
  if (providers.length === 0 || stillChecking(providers)) return;
  if (providerUsable(providers, thread.modelSelection)) return;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const next = yield* botModelSelection(bot, settings);
  if (next.instanceId === thread.modelSelection.instanceId || !providerUsable(providers, next)) {
    return;
  }
  const stamp = yield* Clock.currentTimeMillis;
  yield* orchestrator.dispatch({
    type: "thread.model-selection.set",
    commandId: CommandId.make(`bot-model-repair:${threadId}:${stamp}`),
    threadId,
    modelSelection: next,
  });
  yield* Effect.logInfo("Moved an unstarted bot thread to a usable provider.", {
    bot: bot.handle,
    instanceId: next.instanceId,
    model: next.model,
  });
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
    yield* repairUnstartedThreadModel(bot, existing).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning(`${bot.name}'s thread model was not checked.`, { cause }),
      ),
      Effect.ignore,
    );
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
  yield* orchestrator.dispatch(command).pipe(
    Effect.catchTags({
      OrchestratorThreadAlreadyExistsError: () => Effect.succeed(null),
    }),
  );
  const stored = yield* orchestrator.findThread(threadId);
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

/** Handles a new bot may take before giving up: `name`, then `name-2` and on. */
const MAX_HANDLE_SUFFIX = 99;

/**
 * Creates a bot from the sidebar or MCP: its character preset on the server's
 * default model, with its own memory directory and thread. The look is normalised
 * like a patch; a missing one stays unset so the bot keeps its seeded fallback.
 */
export const createBot = Effect.fn("BotRuntime.createBot")(function* (input: NewBotInput) {
  const store = yield* BotStore.BotStore;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const base = handleFromName(input.name);
  const rolePrompt = rolePromptForCharacter(input.character, input.name);
  let bot: BotStore.StoredBot | null = null;
  // A concurrent create can claim a free handle between the check and the insert, so a conflict
  // on insert moves on to the next suffix too.
  for (let suffix = 1; bot === null; suffix += 1) {
    if (suffix > MAX_HANDLE_SUFFIX) return null;
    const handle = suffix === 1 ? base : `${base}-${suffix}`;
    if (yield* store.handleTaken(handle)) continue;
    bot = yield* store
      .create({
        handle,
        name: input.name,
        rolePrompt,
        main: false,
        character: input.character,
        characterMode: input.characterMode,
        memoryRoot: path.join(config.baseDir, "bots", handle),
        ...(input.shape === undefined ? {} : { shape: normalizeShape(input.shape, handle) }),
        ...(input.color === undefined ? {} : { color: normalizeColor(input.color, handle).id }),
      })
      .pipe(Effect.catchTags({ BotHandleTakenError: () => Effect.succeed(null) }));
  }
  yield* writeStarterMemory(bot);
  yield* ensureBotThread(bot).pipe(
    Effect.tapCause((cause) =>
      Effect.logWarning(`${bot.name}'s thread was not created.`, { cause }),
    ),
    Effect.ignore,
  );
  return (yield* store.get(bot.id)) ?? bot;
});

/** Gives every bot already in the store its own thread. One failing does not stop the rest. */
export const ensureBotThreads = Effect.fn("BotRuntime.ensureBotThreads")(function* () {
  const store = yield* BotStore.BotStore;
  for (const bot of yield* store.list()) {
    yield* Effect.flatMap(clearLegacySeededModel(bot), ensureBotThread).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning(`${bot.name}'s thread was not created.`, { cause }),
      ),
      Effect.ignore,
    );
  }
});

/**
 * Moves a bot's own thread to the model the bot resolves to now (its preferred
 * model, else the bot defaults). Turns already running keep their model.
 */
const syncBotThreadModel = Effect.fn("BotRuntime.syncBotThreadModel")(function* (
  bot: BotStore.StoredBot,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = yield* orchestrator.findManagedBotThreadId(bot.id);
  if (threadId === null) return;
  const thread = yield* orchestrator.findThread(threadId);
  if (thread === null || thread.deletedAt !== null) return;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const next = yield* botModelSelection(bot, settings);
  const current = thread.modelSelection;
  if (current?.instanceId === next.instanceId && current.model === next.model) return;
  const stamp = yield* Clock.currentTimeMillis;
  yield* orchestrator.dispatch({
    type: "thread.model-selection.set",
    commandId: CommandId.make(`bot-model:${bot.id}:${stamp}`),
    threadId,
    modelSelection: next,
  });
});

/**
 * Applies a settings patch. Setting or clearing the preferred model also moves
 * the bot's own thread, so the next turn there runs on what the bot resolves to.
 */
export const updateBotSettings = Effect.fn("BotRuntime.updateBotSettings")(function* (
  bot: BotStore.StoredBot,
  patch: BotSettingsPatch,
) {
  const store = yield* BotStore.BotStore;
  const { shape, color, ...rest } = patch;
  const updated = yield* store.update(bot.id, {
    ...rest,
    ...(shape === undefined ? {} : { shape: shape && normalizeShape(shape, bot.handle) }),
    ...(color === undefined ? {} : { color: color && normalizeColor(color, bot.handle).id }),
  });
  if (updated === null) return null;
  if (patch.main === true) {
    for (const other of yield* store.list()) {
      if (other.id !== bot.id && other.main) yield* store.update(other.id, { main: false });
    }
  }
  const changedModel =
    patch.preferredModel !== undefined &&
    (patch.preferredModel?.instanceId !== bot.preferredModel?.instanceId ||
      patch.preferredModel?.model !== bot.preferredModel?.model);
  if (changedModel) {
    yield* store.writeJsonSetting(preferredModelEditedKey(bot.id), true);
    yield* syncBotThreadModel(updated);
  }
  return updated;
});

/** The settings a bot's resolved model depends on, as one comparable string. */
const botModelSettingsKey = (settings: ServerSettingsShape) =>
  JSON.stringify([
    settings.bots,
    settings.defaultModelSelection,
    settings.fallbackModelSelection,
    settings.textGenerationModelSelection,
  ]);

/** When the bot defaults change, bots without their own model move their threads along. */
const followBotDefaults = Effect.fn("BotRuntime.followBotDefaults")(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const store = yield* BotStore.BotStore;
  const initial = yield* settingsService.getSettings.pipe(
    Effect.map(botModelSettingsKey),
    Effect.orElseSucceed(() => ""),
  );
  const last = yield* Ref.make(initial);
  yield* forkParked(
    Stream.runForEach(settingsService.streamChanges, (settings) =>
      Effect.gen(function* () {
        const key = botModelSettingsKey(settings);
        if ((yield* Ref.getAndSet(last, key)) === key) return;
        for (const bot of yield* store.list()) {
          if (bot.preferredModel !== null) continue;
          yield* syncBotThreadModel(bot).pipe(
            Effect.tapCause((cause) =>
              Effect.logWarning(`${bot.name}'s thread did not follow the bot defaults.`, {
                cause,
              }),
            ),
            Effect.ignore,
          );
        }
      }).pipe(Effect.ignore),
    ).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("The bot defaults listener stopped.", { cause }),
      ),
      Effect.ignore,
    ),
  );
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

/** Prepares existing bots' threads when the process starts. A failure here does not stop the server. */
export const startupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* ensureBotThreads().pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("The bots' threads were not created.", { cause }),
      ),
      Effect.ignore,
    );
    yield* abandonInterruptedMessages().pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("Bot messages a restart cut off were not closed.", { cause }),
      ),
      Effect.ignore,
    );
    yield* Effect.logInfo("Bot threads delegate only through T3.", {
      withheldClaudeTools: CLAUDE_NATIVE_DELEGATION_TOOLS,
      t3Tools: BOT_T3_DELEGATION_TOOLS,
    });
    yield* observeCompletedTurns();
    yield* followBotDefaults();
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
