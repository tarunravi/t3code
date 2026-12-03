// Adapted from R3 Code (MIT): persona and memory join the provider appContext at startTurn.
import type { OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";
import { BotDailyTokenCapError, capSpentKey, nextUsageDayStart, usageDay } from "./BotUsage.ts";

const BOT_COMMUNICATION_INSTRUCTIONS =
  "Do routine work silently. Send a short update when you need a decision, hit a blocker, or learn something that changes the plan. End requested work with the outcome and any action I need to take. Include commands or raw output only when I ask or when a short excerpt helps explain a failure.";

export interface BotAppContextEntry {
  readonly key: string;
  readonly text: string;
  readonly updatedAt: string;
}

export class BotTurnContext extends Context.Service<
  BotTurnContext,
  {
    readonly entriesFor: (
      thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
    ) => Effect.Effect<ReadonlyArray<BotAppContextEntry>>;
    /** Fails when this bot's daily cap is already spent, before the provider starts. */
    readonly gate: (
      thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
    ) => Effect.Effect<void, BotDailyTokenCapError>;
  }
>()("t3/bots/BotTurnContext") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;
  const settingsService = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  /** Tells the bot which models Settings → Bots lets it delegate to; null when any model is fine. */
  const subagentModelsNote = Effect.fn("BotTurnContext.subagentModelsNote")(function* () {
    if (settingsService._tag === "None") return null;
    const settings = yield* settingsService.value.getSettings.pipe(
      Effect.orElseSucceed(() => null),
    );
    const allowed = settings?.bots.subagentModels ?? null;
    if (allowed === null) return null;
    const list = allowed.map((entry) => `${entry.instanceId}/${entry.model}`).join(", ");
    return `Delegate subagent work only to these provider instance/model pairs: ${list || "none"}.`;
  });

  /**
   * Tells the bot it owns a persistent computer when the feature is enabled.
   * Delegated helper threads never see the tools (botOwnerThreadsOnly), so the
   * note names the boundary instead of promising them anything.
   */
  const computerNote = Effect.fn("BotTurnContext.computerNote")(function* () {
    if (settingsService._tag === "None") return null;
    const settings = yield* settingsService.value.getSettings.pipe(
      Effect.orElseSucceed(() => null),
    );
    if (settings?.bots.computer.enabled !== true) return null;
    return (
      "In this conversation you have a persistent computer (a Cua Space) through the " +
      "`bot_computer_*` tools: `bot_computer_attach` joins or creates it, `bot_computer_status` " +
      "and `bot_computer_spaces` report it, `bot_computer_screenshot` shows its screen, " +
      "`bot_computer_act` drives input, `bot_computer_shell` runs commands inside it, and " +
      "`bot_computer_request_takeover` asks the user to take over. The Space does NOT contain " +
      "this host's files: nothing from your workspace is inside it. It persists between turns " +
      "with its disk and sign-ins, and delegated helper threads cannot use it."
    );
  });

  const botFor = Effect.fn("BotTurnContext.botFor")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
  ) {
    const bot =
      thread.managedByBotId !== undefined
        ? yield* store.get(thread.managedByBotId).pipe(Effect.orElseSucceed(() => null))
        : yield* store.findByThread(thread.id).pipe(Effect.orElseSucceed(() => null));
    return bot === null || bot.archivedAt !== null ? null : bot;
  });

  const entriesFor = Effect.fn("BotTurnContext.entriesFor")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
  ) {
    const bot = yield* botFor(thread);
    if (bot === null) return [];
    const body = yield* memory.promptContext(bot).pipe(Effect.orElseSucceed(() => bot.rolePrompt));
    const sealed = bot.sealed
      ? `This bot is sealed. Use only these tools: ${(bot.toolAllowlist ?? []).join(", ") || "none"}.`
      : null;
    const subagents = yield* subagentModelsNote();
    const computer = yield* computerNote();
    const others = (yield* store.list().pipe(Effect.orElseSucceed(() => [])))
      .filter((other) => other.id !== bot.id)
      .map((other) => `${other.name} (@${other.handle})`);
    const tools = [
      "For helpers, use T3's `delegate_task`, never a native subagent or workflow tool.",
      others.length === 0
        ? null
        : `To ask another bot, use \`message_bot\`; its reply comes back in your turn. Bots: ${others.join(", ")}.`,
      "When the user asks for a durable new bot, create it with `t3_bot_create`; it returns the bot id, handle, threadId and projectId. Do not create bots speculatively.",
      "A message another bot's thread sent you came through `message_bot`: your final reply goes back to that bot.",
    ]
      .filter((part) => part !== null)
      .join(" ");
    return [
      {
        key: `bot_persona_${bot.id}`,
        updatedAt: bot.updatedAt,
        text: [body, sealed, subagents, computer, tools, BOT_COMMUNICATION_INSTRUCTIONS]
          .filter((part) => part !== null)
          .join("\n\n"),
      },
    ];
  });

  const gate = Effect.fn("BotTurnContext.gate")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "managedByBotId">,
  ) {
    const bot = yield* botFor(thread);
    if (bot === null || bot.dailyTokenCap === null) return;
    const now = yield* DateTime.now;
    const day = usageDay(now);
    const used = yield* store.tokensUsedToday(bot.id, day).pipe(Effect.orElseSucceed(() => 0));
    const spent = yield* store
      .readJsonSetting(capSpentKey(bot.id, day))
      .pipe(Effect.orElseSucceed(() => null));
    if (used >= bot.dailyTokenCap || spent === true) {
      return yield* new BotDailyTokenCapError({
        botName: bot.name,
        used,
        cap: bot.dailyTokenCap,
        resetAt: nextUsageDayStart(now),
      });
    }
  });

  return BotTurnContext.of({ entriesFor, gate });
});

export const layer = Layer.effect(BotTurnContext, make);
