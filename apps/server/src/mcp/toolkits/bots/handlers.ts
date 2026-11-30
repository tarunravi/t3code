import { parseBotSettingsPatch, parseNewBotInput } from "@t3tools/bots/settings";
import { OrchestratorMcpFailure, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMessaging from "../../../bots/BotMessaging.ts";
import * as BotRuntime from "../../../bots/BotRuntime.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as BotTurnContext from "../../../bots/BotTurnContext.ts";
import { presentBot } from "../../../bots/http.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { refRow } from "./ownership.ts";
import { BotsToolkit, type McpBot } from "./tools.ts";

const failureCode = (reason: BotMessaging.BotMessageError["reason"]) => {
  switch (reason) {
    case "not_a_bot_thread":
    case "cap":
      return "capability_denied" as const;
    case "unknown_bot":
    case "no_thread":
      return "thread_not_found" as const;
    case "delivery":
      return "orchestration_error" as const;
    default:
      return "invalid_request" as const;
  }
};

const fail = (code: OrchestratorMcpFailure["code"], message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code, message }));

const errorText = (cause: unknown) =>
  cause instanceof Error && cause.message !== "" ? cause.message : String(cause);

const storeFailure = (cause: unknown) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: errorText(cause) });

const LIVE = new Set(["queued", "preparing", "starting", "running"]);

/** The bot cards the Bots section shows, each with whether its chat is busy now. */
const describeBots = Effect.fn("BotsMcp.describeBots")(function* (
  bots: ReadonlyArray<BotStore.StoredBot>,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadIds = bots.flatMap((bot) =>
    bot.mainThreadId === null ? [] : [ThreadId.make(bot.mainThreadId)],
  );
  const shells =
    threadIds.length === 0
      ? []
      : (yield* threads
          .getShellSnapshot({ location: "active", threadIds })
          .pipe(Effect.orElseSucceed(() => ({ threads: [] })))).threads;
  const statusOf = new Map(
    shells.map((shell) => [shell.id as string, OrchestratorMcpService.listedThreadStatus(shell)]),
  );
  return yield* Effect.forEach(bots, (bot) =>
    Effect.gen(function* () {
      const card = yield* presentBot(bot).pipe(Effect.mapError(storeFailure));
      const status = bot.mainThreadId === null ? undefined : statusOf.get(bot.mainThreadId);
      return {
        ...refRow(bot),
        main: card.main,
        character: card.character,
        characterMode: card.characterMode,
        pet: card.pet,
        look: { shape: card.shape, color: card.color },
        effectiveModel: card.effectiveModel,
        preferredModel: card.preferredModel,
        dailyTokenCap: card.dailyTokenCap,
        status:
          status === "waiting"
            ? "waiting"
            : status !== undefined && LIVE.has(status)
              ? "working"
              : "idle",
        threadId: card.threadId,
      } satisfies McpBot;
    }),
  );
});

/** Every active bot, seeded ones and their chats first created as the Bots section does. */
const loadBots = Effect.gen(function* () {
  yield* BotRuntime.ensureSeededThreads().pipe(
    Effect.tapCause((cause) => Effect.logWarning("The bots' threads were not created.", { cause })),
    Effect.ignore,
  );
  return yield* (yield* BotStore.BotStore).list().pipe(Effect.mapError(storeFailure));
});

const findBot = Effect.fn("BotsMcp.findBot")(function* (target: string) {
  const bots = yield* loadBots;
  const bot =
    bots.find((candidate) => candidate.id === target.trim()) ??
    BotMessaging.resolveBot(bots, target);
  if (bot !== null) return bot;
  const names = bots.map((candidate) => `${candidate.name} (@${candidate.handle})`).join(", ");
  return yield* fail(
    "invalid_request",
    `No bot is called "${target}". Bots: ${names === "" ? "none" : names}.`,
  );
});

/** Messages a bot from any MCP caller other than another bot's own thread. */
const sendAsAgent = Effect.fn("BotsMcp.sendAsAgent")(function* (input: {
  readonly bot: BotStore.StoredBot;
  readonly message: string;
  readonly waitSeconds: number | undefined;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const { bot } = input;
  if (bot.mainThreadId === null) {
    return yield* fail("thread_not_found", `${bot.name} has no conversation to message yet.`);
  }
  const threadId = ThreadId.make(bot.mainThreadId);
  // The turn start enforces the cap too; checking first reports it instead of a failed run.
  yield* (yield* BotTurnContext.BotTurnContext)
    .gate({ id: threadId, managedByBotId: bot.id })
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
      ),
    );
  // The same send as `t3_thread_send`: attributed to this agent over MCP, never steering the user.
  const sent = yield* service.sendToThread(scope, {
    threadId,
    message: input.message,
    mode: "queue",
  });
  const base = { bot: refRow(bot), threadId, runId: sent.runId };
  if (input.waitSeconds === undefined || input.waitSeconds <= 0) {
    return { ...base, status: "sent" as const, reply: null };
  }
  const waited = yield* service.waitForThread(scope, {
    threadId,
    runId: sent.runId,
    timeoutMs: input.waitSeconds * 1_000,
  });
  if (waited.timedOut) {
    return {
      ...base,
      status: "timed_out" as const,
      reply: null,
      note: `${bot.name} hasn't replied yet. Read it later with t3_bot_list; don't send again.`,
    };
  }
  if (waited.status === "waiting") {
    return {
      ...base,
      status: "waiting" as const,
      reply: null,
      note: `${bot.name} is waiting on the user.`,
    };
  }
  const records = yield* threads
    .getThreadRecords(threadId, ["messages"], {
      messageRunIds: [RunId.make(sent.runId)],
      messageRoles: ["assistant"],
    })
    .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
  const reply =
    records.messages
      .filter((message) => message.role === "assistant" && message.text.trim() !== "")
      .at(-1)
      ?.text.trim() ?? null;
  if (waited.status !== "completed") {
    return {
      ...base,
      status: "failed" as const,
      reply,
      note: `${bot.name}'s turn ended ${waited.status.replace("_", " ")}.`,
    };
  }
  return { ...base, status: "replied" as const, reply };
});

const handlers = {
  message_bot: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const thread = scope.thread;
      if (thread === undefined || !scope.capabilities.has("bot")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a bot's own thread can message another bot.",
        });
      }
      return yield* BotMessaging.messageBot({
        callerThreadId: thread.threadId,
        target: input.bot,
        message: input.message,
        timeoutMs: input.timeoutSeconds === undefined ? undefined : input.timeoutSeconds * 1_000,
      }).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({ code: failureCode(error.reason), message: error.message }),
        ),
      );
    }),
  ),
  t3_bot_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      // Like the Bots HTTP list, which needs the orchestration read scope.
      yield* readCaller();
      if (input.bot === undefined) return { bots: yield* describeBots(yield* loadBots) };
      const bot = yield* findBot(input.bot);
      const bots = yield* describeBots([bot]);
      const count = input.messages ?? 10;
      if (count === 0 || bot.mainThreadId === null) return { bots };
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const read = yield* service.readThread(scope, {
        threadId: ThreadId.make(bot.mainThreadId),
        view: "messages",
        limit: count,
      });
      // Newest first from the read; oldest first reads as a chat.
      const messages = read.items.toReversed().map((item) => ({
        type: item.type,
        text: item.text,
        createdBy: item.createdBy,
        creationSource: item.creationSource,
        ...(item.senderThreadId === undefined ? {} : { senderThreadId: item.senderThreadId }),
        runId: item.runId,
        at: item.updatedAt,
      }));
      return { bots, messages };
    }),
  ),
  // No thread id is known before the bot resolves; the orchestrator still holds the send to the
  // caller's modes, which this declaration hands it as for `t3_thread_send`.
  t3_bot_send: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const bot = yield* findBot(input.bot);
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.thread === undefined || !scope.capabilities.has("bot")) {
          return yield* sendAsAgent({
            bot,
            message: input.message,
            waitSeconds: input.waitSeconds,
          });
        }
        // A bot's own thread keeps message_bot's chain, loop and cap rules.
        const result = yield* BotMessaging.messageBot({
          callerThreadId: scope.thread.threadId,
          target: bot.handle,
          message: input.message,
          timeoutMs:
            input.waitSeconds === undefined || input.waitSeconds <= 0
              ? undefined
              : input.waitSeconds * 1_000,
        }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: failureCode(error.reason),
                message: error.message,
              }),
          ),
        );
        return {
          status: result.status,
          bot: result.bot,
          threadId: result.threadId,
          runId: result.runId,
          reply: result.reply,
          ...(result.note === undefined ? {} : { note: result.note }),
        };
      }),
  ),
  t3_bot_create: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const parsed = parseNewBotInput(input);
      if (!parsed.ok) return yield* fail("invalid_request", parsed.error);
      yield* BotRuntime.ensureSeededBots().pipe(Effect.mapError(storeFailure));
      const bot = yield* BotRuntime.createCustomBot(parsed.input).pipe(
        Effect.mapError(storeFailure),
      );
      if (bot === null) return yield* fail("invalid_request", "Too many bots share that name.");
      const [described] = yield* describeBots([bot]);
      return described ?? (yield* fail("orchestration_error", "The new bot was not found."));
    }),
  ),
  t3_bot_update: McpToolAccess.writesEnvironment(({ bot: target, ...patch }) =>
    Effect.gen(function* () {
      const bot = yield* findBot(target);
      const parsed = parseBotSettingsPatch(patch);
      if (!parsed.ok) return yield* fail("invalid_request", parsed.error);
      const updated = yield* BotRuntime.updateBotSettings(bot, parsed.patch).pipe(
        Effect.mapError(storeFailure),
      );
      if (updated === null) return yield* fail("invalid_request", `${bot.name} was not found.`);
      const [described] = yield* describeBots([updated]);
      return described ?? (yield* fail("orchestration_error", `${bot.name} was not found.`));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BotsToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotsToolkit, handlers);
