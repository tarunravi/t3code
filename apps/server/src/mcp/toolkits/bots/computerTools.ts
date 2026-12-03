import {
  BotComputerAction,
  BotComputerActionResult,
  BotComputerActSafety,
  BotComputerAttachInput,
  BotComputerPendingTakeover,
  BotComputerRequestTakeoverInput,
  BotComputerScreenshot,
  BotComputerShellInput,
  BotComputerShellResult,
  BotComputerSnapshot,
  BotComputerSpaceSummary,
} from "@t3tools/bots/computer";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotComputerService from "../../../bots/computer/BotComputerService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const computerDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  BotStore.BotStore,
  BotComputerService.BotComputerService,
];

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: computerDependencies,
};

// Every tool in this file is Phase-1 gated to a bot's own (non-subagent)
// thread; `McpToolAccess.toLayer` dies without the annotation.
const BotComputerStatusTool = Tool.make("bot_computer_status", {
  ...shared,
  description:
    "Your computer's state: attached Space, control state (ready/awaiting_help/human_control), and any pending help request.",
  success: BotComputerSnapshot,
})
  .annotate(Tool.Title, "Bot computer status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerSpacesTool = Tool.make("bot_computer_spaces", {
  ...shared,
  description:
    "List Cua Spaces you could attach to with bot_computer_attach. Spaces persist: rejoining one keeps its disk and sign-ins.",
  success: Schema.Struct({ spaces: Schema.Array(BotComputerSpaceSummary) }),
})
  .annotate(Tool.Title, "List attachable Spaces")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerAttachTool = Tool.make("bot_computer_attach", {
  ...shared,
  description:
    "Attach your computer: join the T3-managed Space `spaceId` names, or create one when it is absent. Idempotent: calling again while attached returns your status.",
  // Image, network, and target stay operator-only: a model choosing them gets
  // cloud spend (`--on aws`) or lateral movement (`host:<machine>`).
  parameters: Schema.Struct({
    spaceId: BotComputerAttachInput.fields.spaceId,
    createIfMissing: BotComputerAttachInput.fields.createIfMissing,
    displayName: BotComputerAttachInput.fields.displayName,
  }),
  success: BotComputerSnapshot,
})
  .annotate(Tool.Title, "Attach bot computer")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerObserveResult = Schema.Struct({
  controlState: BotComputerSnapshot.fields.controlState,
  generation: BotComputerSnapshot.fields.generation,
  screenshot: BotComputerScreenshot,
});

export const BotComputerScreenshotTool = Tool.make("bot_computer_screenshot", {
  ...shared,
  // Image tools go through `registerImageTool`; failures must stay in the
  // error channel (like device tools), not return as structured results.
  failureMode: "error",
  description:
    "See your computer's screen as a PNG. Fails while a human controls it; wait for the handback message instead of retrying.",
  success: BotComputerObserveResult,
})
  .annotate(Tool.Title, "Screenshot bot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerActTool = Tool.make("bot_computer_act", {
  ...shared,
  description:
    "Act on your computer: a batch of click/type/key/hotkey/scroll/drag/launch actions, in order. Fails while a human controls it.",
  parameters: Schema.Struct({
    actions: Schema.Array(BotComputerAction).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
    safety: Schema.optionalKey(BotComputerActSafety),
  }),
  success: Schema.Struct({ results: Schema.Array(BotComputerActionResult) }),
})
  .annotate(Tool.Title, "Act on bot computer")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerShellTool = Tool.make("bot_computer_shell", {
  ...shared,
  description:
    "Run a shell command inside your computer (not on this host; your workspace files are not there). timeoutSeconds caps at 90. Fails while a human controls it.",
  parameters: Schema.Struct({
    command: BotComputerShellInput.fields.command,
    timeoutSeconds: BotComputerShellInput.fields.timeoutSeconds,
  }),
  success: BotComputerShellResult,
})
  .annotate(Tool.Title, "Shell in bot computer")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

const BotComputerRequestTakeoverTool = Tool.make("bot_computer_request_takeover", {
  ...shared,
  description:
    "Ask a human to take over your computer (for a login, 2FA, captcha, or anything you cannot do). Returns immediately; your next computer call after their handback is announced in a message. Stop calling computer tools until then.",
  parameters: Schema.Struct({
    kind: BotComputerRequestTakeoverInput.fields.kind,
    reason: BotComputerRequestTakeoverInput.fields.reason,
    url: BotComputerRequestTakeoverInput.fields.url,
  }),
  success: Schema.Struct({
    controlState: BotComputerSnapshot.fields.controlState,
    pendingTakeover: Schema.NullOr(BotComputerPendingTakeover),
  }),
})
  .annotate(Tool.Title, "Request computer takeover")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botOwnerThreadsOnly);

export const BotComputerToolkit = Toolkit.make(
  BotComputerStatusTool,
  BotComputerSpacesTool,
  BotComputerAttachTool,
  BotComputerActTool,
  BotComputerShellTool,
  BotComputerRequestTakeoverTool,
);

export const BotComputerScreenshotToolkit = Toolkit.make(BotComputerScreenshotTool);
