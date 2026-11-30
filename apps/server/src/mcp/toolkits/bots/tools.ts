import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotStore from "../../../bots/BotStore.ts";
import * as BotTurnContext from "../../../bots/BotTurnContext.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const BotRef = Schema.Struct({ id: Schema.String, handle: Schema.String, name: Schema.String });

const MessageBotResult = Schema.Struct({
  status: Schema.Literals(["replied", "timed_out", "waiting", "failed"]),
  bot: BotRef,
  from: BotRef,
  threadId: Schema.String,
  runId: Schema.String,
  handoffId: Schema.String,
  reply: Schema.NullOr(Schema.String),
  note: Schema.optional(Schema.String),
});

const MessageBotTool = Tool.make("message_bot", {
  description:
    "Message another bot and get its reply in this turn. It answers in its own chat with its own model and memory. Not for helpers: use `delegate_task`.",
  parameters: Schema.Struct({
    bot: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)).annotate({
      description: "Its name or handle, e.g. `Kai` or `@kai`.",
    }),
    message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)),
    timeoutSeconds: Schema.optional(
      Schema.Finite.annotate({ description: "How long to wait for the reply. Default 300." }),
    ),
  }),
  success: MessageBotResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    BotStore.BotStore,
    BotTurnContext.BotTurnContext,
    Orchestrator.OrchestratorV2,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Message another bot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly);

export const BotsToolkit = Toolkit.make(MessageBotTool);
