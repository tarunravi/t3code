import {
  BotComputerNotReadyError,
  BotComputerSpacePolicyError,
  BotComputerStaleGenerationError,
  type BotComputerToolError,
} from "@t3tools/bots/computer";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as BotComputerService from "../../../bots/computer/BotComputerService.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { pngDimensions } from "../device/handlers.ts";
import { BotComputerScreenshotToolkit, BotComputerToolkit } from "./computerTools.ts";

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isNotReady = Schema.is(BotComputerNotReadyError);
const isStaleGeneration = Schema.is(BotComputerStaleGenerationError);
const isSpacePolicy = Schema.is(BotComputerSpacePolicyError);

const errorText = (cause: unknown) =>
  cause instanceof Error && cause.message !== "" ? cause.message : String(cause);

/** Computer failures fold to the failure contract; the store's own errors stay opaque. */
const toolError = (cause: unknown) => {
  if (isOrchestratorMcpFailure(cause)) return cause;
  if (isNotReady(cause)) {
    return new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `Your computer is ${cause.controlState.replace("_", " ")}: it answers again once a human hands it back.`,
    });
  }
  if (isStaleGeneration(cause)) {
    return new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Control of your computer changed while that ran; the result was discarded.",
    });
  }
  if (isSpacePolicy(cause)) {
    return new OrchestratorMcpFailure({ code: "capability_denied", message: cause.reason });
  }
  const tagged = cause as BotComputerToolError;
  return new OrchestratorMcpFailure({
    code:
      tagged._tag === "BotComputerSpaceNotFoundError" ||
      tagged._tag === "BotComputerAmbiguousSpaceError" ||
      tagged._tag === "BotComputerUnsupportedError"
        ? ("invalid_request" as const)
        : ("orchestration_error" as const),
    message: errorText(cause),
  });
};

/** The bot whose own thread is calling; subagent threads were gated at EnabledWhen. */
const callingBot = Effect.fn("BotsComputerMcp.callingBot")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const store = yield* BotStore.BotStore;
  const threadId = scope.thread?.threadId;
  const bot =
    threadId === undefined
      ? null
      : yield* store.findByThread(threadId).pipe(Effect.orElseSucceed(() => null));
  if (bot === null || scope.thread?.subagent === true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only a bot's own conversation can use its computer tools.",
    });
  }
  return bot;
});

const standardHandlers = {
  bot_computer_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      return yield* service.snapshot(bot);
    }).pipe(Effect.mapError(toolError)),
  ),
  bot_computer_spaces: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      return { spaces: yield* service.spaces };
    }).pipe(Effect.mapError(toolError)),
  ),
  bot_computer_attach: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      return yield* service.attach(bot, input);
    }).pipe(Effect.mapError(toolError)),
  ),
  bot_computer_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      return {
        results: yield* service.act(
          bot,
          input.actions,
          input.safety?.description === undefined ? {} : { description: input.safety.description },
        ),
      };
    }).pipe(Effect.mapError(toolError)),
  ),
  bot_computer_shell: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      return yield* service.shell(bot, input.command, input.timeoutSeconds);
    }).pipe(Effect.mapError(toolError)),
  ),
  bot_computer_request_takeover: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      const snapshot = yield* service.requestTakeover(bot, {
        kind: input.kind,
        reason: input.reason,
        ...(input.url === undefined ? {} : { url: input.url }),
      });
      return {
        controlState: snapshot.controlState,
        pendingTakeover: snapshot.pendingTakeover,
      };
    }).pipe(Effect.mapError(toolError)),
  ),
} satisfies McpToolAccess.Handlers<typeof BotComputerToolkit.tools>;

// Image path: returns `{screenshot: {data, mimeType, width, height}, ...}`
// for `registerImageTool` in McpHttpServer.
const screenshotHandlers = {
  bot_computer_screenshot: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot();
      const service = yield* BotComputerService.BotComputerService;
      const shot = yield* service.observe(bot);
      const status = yield* service.snapshot(bot);
      const png = Buffer.from(shot.data, "base64");
      const size = pngDimensions(png);
      return {
        controlState: status.controlState,
        generation: status.generation,
        screenshot: {
          mimeType: "image/png" as const,
          data: shot.data,
          width: size.width || shot.width,
          height: size.height || shot.height,
        },
      };
    }).pipe(Effect.mapError(toolError)),
  ),
} satisfies McpToolAccess.Handlers<typeof BotComputerScreenshotToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotComputerToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(
  BotComputerScreenshotToolkit,
  screenshotHandlers,
);
