/**
 * `message_bot`: the message becomes a turn in the target bot's own thread,
 * attributed to the sender, and the reply returns as the tool result. Each
 * exchange is a `bot_handoffs` row, which bounds chains and refuses loops.
 */
import { CommandId, MessageId, type BotId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";

const MESSAGE_BOT_DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MESSAGE_BOT_MAX_TIMEOUT_MS = 15 * 60_000;
/** How far up a chain of waiting bots a loop check looks; the depth limit stops chains first. */
const MAX_CHAIN_WALK = 16;

export class BotMessageError extends Schema.TaggedError<BotMessageError>()("BotMessageError", {
  reason: Schema.Literals([
    "not_a_bot_thread",
    "unknown_bot",
    "self",
    "depth",
    "loop",
    "cap",
    "no_thread",
    "delivery",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface MessageBotInput {
  readonly callerThreadId: ThreadId;
  /** A bot's handle (`kai`, `@kai`) or name (`Kai`). */
  readonly target: string;
  readonly message: string;
  readonly timeoutMs?: number | undefined;
}

export interface MessageBotResult {
  readonly status: "replied" | "timed_out" | "waiting" | "failed";
  readonly bot: { readonly id: BotId; readonly handle: string; readonly name: string };
  readonly from: { readonly id: BotId; readonly handle: string; readonly name: string };
  readonly threadId: ThreadId;
  readonly runId: string;
  readonly handoffId: string;
  readonly reply: string | null;
  readonly note?: string;
}

const normalized = (value: string) => value.trim().replace(/^@+/u, "").toLowerCase();

/** The bot `target` names: by handle first, then by name. Archived bots are not addressable. */
export const resolveBot = (
  bots: ReadonlyArray<BotStore.StoredBot>,
  target: string,
): BotStore.StoredBot | null => {
  const wanted = normalized(target);
  if (wanted === "") return null;
  return (
    bots.find((bot) => bot.handle.toLowerCase() === wanted) ??
    bots.find((bot) => bot.name.trim().toLowerCase() === wanted) ??
    null
  );
};

/** Widens each return to the one result type the tool declares. */
const answer = (result: MessageBotResult): MessageBotResult => result;

const botRef = (bot: BotStore.StoredBot) => ({ id: bot.id, handle: bot.handle, name: bot.name });

const failWith = (reason: BotMessageError["reason"], detail: string) =>
  Effect.fail(new BotMessageError({ reason, detail }));

const describeError = (cause: unknown) =>
  cause instanceof Error && cause.message !== "" ? cause.message : String(cause);

export const messageBot = Effect.fn("BotMessaging.messageBot")(function* (input: MessageBotInput) {
  const store = yield* BotStore.BotStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const turnContext = yield* BotTurnContext.BotTurnContext;

  const storeFailure = (cause: unknown) =>
    new BotMessageError({ reason: "delivery", detail: describeError(cause) });

  const callerShell = yield* orchestrator
    .getThreadShell(input.callerThreadId)
    .pipe(Effect.orElseSucceed(() => null));
  const callerBotId = callerShell?.managedByBotId;
  const caller =
    callerBotId === undefined
      ? null
      : yield* store.get(callerBotId).pipe(Effect.mapError(storeFailure));
  if (caller === null || caller.archivedAt !== null) {
    return yield* failWith("not_a_bot_thread", "Only a bot's own thread can message another bot.");
  }

  const bots = yield* store.list().pipe(Effect.mapError(storeFailure));
  const target = resolveBot(bots, input.target);
  if (target === null) {
    const others = bots.filter((bot) => bot.id !== caller.id).map((bot) => bot.name);
    return yield* failWith(
      "unknown_bot",
      `No bot is called "${input.target}". ${others.length === 0 ? "There are no other bots." : `You can message: ${others.join(", ")}.`}`,
    );
  }
  if (target.id === caller.id) {
    return yield* failWith("self", "A bot can't message itself. Answer in your own reply instead.");
  }

  // The message this thread is answering, if another bot is waiting on it.
  const answering = yield* store
    .pendingHandoffInto(input.callerThreadId)
    .pipe(Effect.mapError(storeFailure));
  const depth = (answering?.depth ?? 0) + 1;
  if (depth > BotStore.HANDOFF_DEPTH_LIMIT) {
    return yield* failWith(
      "depth",
      `${BotStore.HANDOFF_DEPTH_LIMIT} bots are already waiting on each other in this chain. Answer with what you know instead of messaging ${target.name}.`,
    );
  }
  const waiting = new Set<string>();
  let link = answering;
  for (let step = 0; link !== null && step < MAX_CHAIN_WALK; step += 1) {
    waiting.add(link.fromBotId);
    link = yield* store.pendingHandoffInto(link.sourceThreadId).pipe(Effect.mapError(storeFailure));
  }
  if (waiting.has(target.id)) {
    return yield* failWith(
      "loop",
      `${target.name} is waiting on your reply already. Put what you want to tell ${target.name} in your final reply instead of messaging back.`,
    );
  }

  const targetThreadId = yield* orchestrator
    .findManagedBotThreadId(target.id)
    .pipe(Effect.orElseSucceed(() => null));
  const targetShell =
    targetThreadId === null
      ? null
      : yield* orchestrator.getThreadShell(targetThreadId).pipe(Effect.orElseSucceed(() => null));
  if (targetThreadId === null || targetShell === null || targetShell.deletedAt !== null) {
    return yield* failWith("no_thread", `${target.name} has no conversation to message yet.`);
  }

  // The target's own cap applies to the turn this message starts.
  yield* turnContext
    .gate({ id: targetThreadId, managedByBotId: target.id })
    .pipe(
      Effect.mapError((error) => new BotMessageError({ reason: "cap", detail: error.message })),
    );

  const { id: handoffId } = yield* store
    .handoff({
      fromBotId: caller.id,
      toBotId: target.id,
      sourceThreadId: input.callerThreadId,
      targetThreadId,
      prompt: input.message,
      depth,
    })
    .pipe(Effect.mapError(storeFailure));
  const settle = (patch: Parameters<BotStore.BotStore["Service"]["updateHandoff"]>[1]) =>
    store.updateHandoff(handoffId, patch).pipe(
      Effect.tapCause((cause) => Effect.logWarning("Could not record a bot message.", { cause })),
      Effect.ignore,
    );

  const sent = yield* threads
    .sendToThread({
      projectId: targetShell.projectId,
      commandId: CommandId.make(`bot-message:${handoffId}`),
      messageId: MessageId.make(`bot-message:${handoffId}`),
      threadId: targetThreadId,
      senderThreadId: input.callerThreadId,
      text: input.message,
      attachments: [],
      // Queued, never steered: a turn the user is in keeps its own subject.
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    })
    .pipe(
      Effect.tapError((error) => settle({ status: "failed", error: describeError(error) })),
      Effect.mapError(
        (error) =>
          new BotMessageError({
            reason: "delivery",
            detail: `Couldn't deliver the message to ${target.name}: ${describeError(error)}`,
          }),
      ),
    );
  const runId = sent.run.id;
  yield* settle({ runId });

  const base = {
    bot: botRef(target),
    from: botRef(caller),
    threadId: targetThreadId,
    runId,
    handoffId,
  };
  const timeoutMs = Math.min(
    MESSAGE_BOT_MAX_TIMEOUT_MS,
    Math.max(1_000, input.timeoutMs ?? MESSAGE_BOT_DEFAULT_TIMEOUT_MS),
  );
  const waited = yield* threads
    .waitForThread({ projectId: targetShell.projectId, threadId: targetThreadId, runId, timeoutMs })
    .pipe(
      Effect.tapError((error) => settle({ status: "failed", error: describeError(error) })),
      Effect.mapError(
        (error) =>
          new BotMessageError({
            reason: "delivery",
            detail: `Couldn't follow ${target.name}'s reply: ${describeError(error)}`,
          }),
      ),
    );
  const run = waited.run;
  if (waited.timedOut || run === null) {
    yield* settle({ status: "timed_out" });
    return answer({
      ...base,
      status: "timed_out",
      reply: null,
      note: `${target.name} hasn't replied yet. The reply will show in ${target.name}'s chat; don't send the message again.`,
    });
  }
  if (run.status === "waiting") {
    yield* settle({ status: "timed_out" });
    return answer({
      ...base,
      status: "waiting",
      reply: null,
      note: `${target.name} is waiting on the user before it can reply.`,
    });
  }

  const { turnItems } = yield* threads
    .getThreadRecords(targetThreadId, ["turnItems"], {
      turnItemRunId: run.id,
      turnItemTypes: ["assistant_message"],
    })
    .pipe(Effect.orElseSucceed(() => ({ turnItems: [] })));
  let reply: string | null = null;
  for (const item of turnItems.toReversed()) {
    if (item.type !== "assistant_message" || item.delivery === "async" || item.streaming) continue;
    const text = item.text.trim();
    if (text === "") continue;
    if (item.phase === "final_answer") {
      reply = text;
      break;
    }
    if (item.phase === undefined) reply ??= text;
  }

  if (run.status !== "completed") {
    const error = `${target.name}'s turn ended ${run.status.replace("_", " ")}.`;
    yield* settle({ status: "failed", error, ...(reply === null ? {} : { reply }) });
    return answer({ ...base, status: "failed", reply, note: error });
  }
  yield* settle({ status: "replied", ...(reply === null ? {} : { reply }) });
  return answer({ ...base, status: "replied", reply });
});

/** At start: no sender is still waiting on a message a restart cut off. */
export const abandonInterruptedMessages = Effect.fn("BotMessaging.abandonInterruptedMessages")(
  function* () {
    const store = yield* BotStore.BotStore;
    const abandoned = yield* store.abandonPendingHandoffs();
    if (abandoned > 0) {
      yield* Effect.logInfo("Closed bot messages a restart cut off.", { abandoned });
    }
  },
);
