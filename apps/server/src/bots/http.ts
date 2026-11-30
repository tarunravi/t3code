import { avatarModelPath } from "@t3tools/bots/avatarModel";
import { parseBotHttpPath } from "@t3tools/bots/httpPath";
import { parseBotSettingsPatch } from "@t3tools/bots/settings";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as BotRuntime from "./BotRuntime.ts";
import * as BotStore from "./BotStore.ts";

const presentBot = (bot: BotStore.StoredBot) => ({
  id: bot.id,
  handle: bot.handle,
  name: bot.name,
  main: bot.main,
  character: bot.character,
  threadId: bot.mainThreadId,
  characterState: bot.characterState,
  modelPath: avatarModelPath({
    handle: bot.handle,
    configured: bot.modelPath,
    env: process.env,
  }),
  configuredModelPath: bot.modelPath,
  preferredModel: bot.preferredModel,
  coreScriptUrl: bot.coreScriptUrl,
  sealed: bot.sealed,
  dailyTokenCap: bot.dailyTokenCap,
});

const NO_STORE = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

const mimeFor = (relativePath: string) => {
  if (relativePath.endsWith(".json")) return "application/json";
  if (relativePath.endsWith(".png")) return "image/png";
  if (relativePath.endsWith(".jpg") || relativePath.endsWith(".jpeg")) return "image/jpeg";
  if (relativePath.endsWith(".webp")) return "image/webp";
  if (relativePath.endsWith(".js")) return "text/javascript";
  return "application/octet-stream";
};

const unauthorized = HttpServerResponse.text("Unauthorized", { status: 401, headers: NO_STORE });

const handle = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope)) {
    return unauthorized;
  }
  const url = request.url.startsWith("/") ? request.url : new URL(request.url).pathname;
  const pathname = url.split("?", 1)[0] ?? url;
  const route = parseBotHttpPath(pathname);
  if (route === null)
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  yield* BotRuntime.ensureSeededBots();
  const store = yield* BotStore.BotStore;
  if (route.kind === "list") {
    yield* BotRuntime.ensureSeededThreads().pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("The bots' threads were not created.", { cause }),
      ),
      Effect.ignore,
    );
    const bots = yield* store.list();
    return yield* HttpServerResponse.json({ bots: bots.map(presentBot) }, { headers: NO_STORE });
  }
  const bot = yield* store.getByHandle(route.handle);
  if (bot === null) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  if (route.kind === "bot") {
    return yield* HttpServerResponse.json({ bot: presentBot(bot) }, { headers: NO_STORE });
  }
  if (route.kind === "threads") {
    return HttpServerResponse.text("Use POST to start a thread.", {
      status: 405,
      headers: NO_STORE,
    });
  }
  if (route.kind === "mcp") {
    return yield* HttpServerResponse.json(
      {
        name: "t3-bot",
        handle: bot.handle,
        tools: ["memory_read", "memory_append", "avatar_emote", "avatar_say", "bot_handoff"],
      },
      { headers: NO_STORE },
    );
  }
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const absolute = path.join(bot.memoryRoot, "avatar", route.relativePath);
  const root = path.join(bot.memoryRoot, "avatar");
  if (!absolute.startsWith(`${root}${path.sep}`) && absolute !== root) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  const exists = yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  return yield* HttpServerResponse.file(absolute, {
    headers: {
      ...NO_STORE,
      "content-type": mimeFor(route.relativePath),
      "content-security-policy": "default-src 'none'",
    },
  });
});

/**
 * `PATCH /api/bots/<handle>` with any of `preferredModel`, `dailyTokenCap` and
 * `modelPath` (null clears). Needs the settings write scope.
 */
const patchSettings = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (session._tag === "None" || !session.value.scopes.includes(AuthSettingsWriteScope)) {
    return unauthorized;
  }
  const url = request.url.startsWith("/") ? request.url : new URL(request.url).pathname;
  const route = parseBotHttpPath(url.split("?", 1)[0] ?? url);
  if (route?.kind !== "bot") {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  yield* BotRuntime.ensureSeededBots();
  const store = yield* BotStore.BotStore;
  const bot = yield* store.getByHandle(route.handle);
  if (bot === null) return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
  const parsed = parseBotSettingsPatch(body);
  if (!parsed.ok) {
    return yield* HttpServerResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }
  const updated = yield* BotRuntime.updateBotSettings(bot, parsed.patch);
  if (updated === null) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  return yield* HttpServerResponse.json({ bot: presentBot(updated) }, { headers: NO_STORE });
});

/** `POST /api/bots/<handle>/threads` starts another thread for that bot. */
const createThread = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationOperateScope)) {
    return unauthorized;
  }
  const url = request.url.startsWith("/") ? request.url : new URL(request.url).pathname;
  const route = parseBotHttpPath(url.split("?", 1)[0] ?? url);
  if (route?.kind !== "threads") {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  yield* BotRuntime.ensureSeededBots();
  const store = yield* BotStore.BotStore;
  const bot = yield* store.getByHandle(route.handle);
  if (bot === null) return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  const threadId = yield* BotRuntime.createBotThread(bot);
  return yield* HttpServerResponse.json({ threadId }, { status: 201, headers: NO_STORE });
});

export const layer = Layer.mergeAll(
  HttpRouter.add("GET", "/api/bots", handle),
  HttpRouter.add("GET", "/api/bots/*", handle),
  HttpRouter.add("PATCH", "/api/bots/*", patchSettings),
  HttpRouter.add("POST", "/api/bots/*", createThread),
);
