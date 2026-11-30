import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMessaging from "../../../bots/BotMessaging.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BotsToolkit } from "./tools.ts";

const failureCode = (reason: BotMessaging.BotMessageError["reason"]) => {
  switch (reason) {
    case "not_a_bot_thread":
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
} satisfies McpToolAccess.Handlers<typeof BotsToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotsToolkit, handlers);
