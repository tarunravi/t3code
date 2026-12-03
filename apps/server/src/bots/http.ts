import { avatarModelPath } from "@t3tools/bots/avatarModel";
import { parseBotHttpPath } from "@t3tools/bots/httpPath";
import { normalizeColor, normalizeShape } from "@t3tools/bots/look";
import { botPetEnabled, parseBotSettingsPatch, parseNewBotInput } from "@t3tools/bots/settings";
import { botVoice, MAX_SPOKEN_CHARS, MAX_VOICE_INPUT_BYTES, spokenText } from "@t3tools/bots/voice";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as BotAvatarFiles from "./BotAvatarFiles.ts";
import * as BotRuntime from "./BotRuntime.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotStore from "./BotStore.ts";
import * as BotVoice from "./BotVoice.ts";

/** The bot card, with the model its threads run on now and the one the bot defaults give it. */
export const presentBot = Effect.fn("BotHttp.presentBot")(function* (bot: BotStore.StoredBot) {
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const effective = yield* BotRuntime.botModelSelection(bot, settings);
  const fallback =
    bot.preferredModel === null
      ? effective
      : yield* BotRuntime.botModelSelection({ preferredModel: null }, settings);
  return {
    ...botCard(bot),
    effectiveModel: { instanceId: effective.instanceId, model: effective.model },
    /** What the bot runs on without a model of its own. */
    defaultModel: { instanceId: fallback.instanceId, model: fallback.model },
  };
});

const botCard = (bot: BotStore.StoredBot) => ({
  id: bot.id,
  handle: bot.handle,
  name: bot.name,
  main: bot.main,
  character: bot.character,
  threadId: bot.mainThreadId,
  projectId: bot.projectId,
  characterState: bot.characterState,
  modelPath: avatarModelPath({
    handle: bot.handle,
    character: bot.character,
    configured: bot.modelPath,
    env: process.env,
  }),
  configuredModelPath: bot.modelPath,
  preferredModel: bot.preferredModel,
  coreScriptUrl: bot.coreScriptUrl,
  sealed: bot.sealed,
  dailyTokenCap: bot.dailyTokenCap,
  voice: botVoice(bot.character, bot.voice),
  configuredVoice: bot.voice ?? null,
  // Seeded by the handle, so a bot without a stored look shows the same one everywhere.
  shape: normalizeShape(bot.shape, bot.handle),
  color: normalizeColor(bot.color, bot.handle).id,
  characterMode: bot.characterMode === true,
  configuredPet: bot.pet ?? null,
  pet: botPetEnabled(bot),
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
  const store = yield* BotStore.BotStore;
  if (route.kind === "list") {
    yield* BotRuntime.ensureBotThreads().pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("The bots' threads were not created.", { cause }),
      ),
      Effect.ignore,
    );
    const bots = yield* store.list();
    return yield* HttpServerResponse.json(
      { bots: yield* Effect.forEach(bots, presentBot) },
      { headers: NO_STORE },
    );
  }
  const bot = yield* store.getByHandle(route.handle);
  if (bot === null) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  if (route.kind === "bot") {
    return yield* HttpServerResponse.json({ bot: yield* presentBot(bot) }, { headers: NO_STORE });
  }
  if (
    route.kind === "threads" ||
    route.kind === "speech" ||
    route.kind === "transcribe" ||
    route.kind === "avatar-error"
  ) {
    return HttpServerResponse.text("Use POST.", {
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
  if (route.kind === "computer") {
    // The viewer proxy ships in Slice 3; nothing serves this route yet.
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  const absolute = yield* BotAvatarFiles.resolveAvatarFile({
    handle: bot.handle,
    character: bot.character,
    memoryRoot: bot.memoryRoot,
    relativePath: route.relativePath,
  });
  if (absolute === null) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  return yield* HttpServerResponse.file(absolute, {
    headers: {
      ...NO_STORE,
      "content-type": mimeFor(route.relativePath),
      "content-security-policy": "default-src 'none'",
    },
  });
});

/**
 * `PATCH /api/bots/<handle>` changes settings. `DELETE` archives the bot.
 * Both require the settings write scope.
 */
const botSettings = Effect.fn("BotHttp.botSettings")(function* (method: "PATCH" | "DELETE") {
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
  const store = yield* BotStore.BotStore;
  if (method === "DELETE") {
    return (yield* store.archive(route.handle))
      ? HttpServerResponse.empty({ status: 204, headers: NO_STORE })
      : HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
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
  return yield* HttpServerResponse.json({ bot: yield* presentBot(updated) }, { headers: NO_STORE });
});

/**
 * `POST /api/bots` with `{ name, shape?, color? }` creates a custom bot and its
 * thread. Needs the settings write scope, like changing a bot.
 */
const createBot = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (session._tag === "None" || !session.value.scopes.includes(AuthSettingsWriteScope)) {
    return unauthorized;
  }
  const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
  const parsed = parseNewBotInput(body);
  if (!parsed.ok) {
    return yield* HttpServerResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }
  const bot = yield* BotRuntime.createBot(parsed.input);
  if (bot === null) {
    return yield* HttpServerResponse.json(
      { error: "Too many bots share that name." },
      { status: 409, headers: NO_STORE },
    );
  }
  return yield* HttpServerResponse.json(
    { bot: yield* presentBot(bot) },
    { status: 201, headers: NO_STORE },
  );
});

const voiceFailure = (error: BotVoice.BotVoiceError) =>
  HttpServerResponse.json(
    { error: error.message },
    {
      status: error.reason === "no_key" ? 503 : error.reason === "empty" ? 400 : 502,
      headers: NO_STORE,
    },
  );

/**
 * `POST /api/bots/<handle>/speech` with `{ text }` reads it aloud in the bot's
 * voice: `{ audioBase64, contentType, durationSeconds, timestamps }`. The text
 * is reduced to its spoken words and capped, so one reply costs at most
 * `MAX_SPOKEN_CHARS` characters of TTS.
 */
const speak = Effect.fn("BotHttp.speak")(
  function* (bot: BotStore.StoredBot, request: HttpServerRequest.HttpServerRequest) {
    const body = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
    const raw =
      typeof body === "object" && body !== null ? (body as { text?: unknown }).text : undefined;
    if (typeof raw !== "string" || raw.length > 20 * MAX_SPOKEN_CHARS) {
      return yield* HttpServerResponse.json(
        { error: "Send { text }." },
        { status: 400, headers: NO_STORE },
      );
    }
    const text = spokenText(raw);
    const voice = botVoice(bot.character, bot.voice);
    const speech = yield* BotVoice.synthesize(text, voice);
    yield* Effect.logInfo("Bot speech", {
      bot: bot.handle,
      voice,
      characters: speech.characters,
      seconds: speech.durationSeconds,
    });
    return yield* HttpServerResponse.json(
      {
        audioBase64: speech.audioBase64,
        contentType: speech.contentType,
        durationSeconds: speech.durationSeconds,
        timestamps: speech.timestamps,
        text,
      },
      { headers: NO_STORE },
    );
  },
  Effect.catchTags({ BotVoiceError: voiceFailure }),
);

/** `POST /api/bots/<handle>/transcribe` with a recorded clip as the body returns `{ text }`. */
const listen = Effect.fn("BotHttp.listen")(
  function* (bot: BotStore.StoredBot, request: HttpServerRequest.HttpServerRequest) {
    const length = Number(request.headers["content-length"] ?? "0");
    if (!Number.isFinite(length) || length > MAX_VOICE_INPUT_BYTES) {
      return HttpServerResponse.text("Too long.", { status: 413, headers: NO_STORE });
    }
    const audio = yield* request.arrayBuffer.pipe(
      Effect.map((buffer) => new Uint8Array(buffer)),
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_VOICE_INPUT_BYTES)),
      Effect.option,
    );
    if (Option.isNone(audio)) {
      return HttpServerResponse.text("Too long.", { status: 413, headers: NO_STORE });
    }
    const contentType = (request.headers["content-type"] ?? "audio/webm").split(";", 1)[0] ?? "";
    const heard = yield* BotVoice.transcribe(audio.value, contentType.trim() || "audio/webm");
    yield* Effect.logInfo("Bot voice input", { bot: bot.handle, seconds: heard.durationSeconds });
    return yield* HttpServerResponse.json({ text: heard.text }, { headers: NO_STORE });
  },
  Effect.catchTags({ BotVoiceError: voiceFailure }),
);

const MAX_AVATAR_ERROR_CHARS = 2000;

/**
 * `POST /api/bots/<handle>/avatar-error` with `{ stage, message, url? }` records why the renderer
 * kept the placeholder face. The desktop renderer's console is not saved, so this is the only
 * place a packaged app's Live2D failure shows up.
 */
const reportAvatarError = Effect.fn("BotHttp.reportAvatarError")(function* (
  bot: BotStore.StoredBot,
  request: HttpServerRequest.HttpServerRequest,
) {
  const body = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(16 * 1024)),
    Effect.orElseSucceed(() => undefined),
  );
  const field = (name: string) => {
    const value =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>)[name] : null;
    return typeof value === "string" ? value.slice(0, MAX_AVATAR_ERROR_CHARS) : null;
  };
  yield* Effect.logWarning("The bot avatar could not load in the renderer.", {
    bot: bot.handle,
    stage: field("stage") ?? "unknown",
    message: field("message") ?? "no message",
    url: field("url") ?? "none",
  });
  return HttpServerResponse.empty({ status: 204, headers: NO_STORE });
});

/**
 * `POST /api/bots/<handle>/threads` starts another thread for that bot;
 * `/speech` and `/transcribe` are the bot's voice.
 */
const createThread = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  const url = request.url.startsWith("/") ? request.url : new URL(request.url).pathname;
  const route = parseBotHttpPath(url.split("?", 1)[0] ?? url);
  // Reporting an avatar failure needs only the read scope that loading the avatar needs.
  const scope =
    route?.kind === "avatar-error" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope;
  if (session._tag === "None" || !session.value.scopes.includes(scope)) {
    return unauthorized;
  }
  if (
    route?.kind !== "threads" &&
    route?.kind !== "speech" &&
    route?.kind !== "transcribe" &&
    route?.kind !== "avatar-error"
  ) {
    return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  }
  const store = yield* BotStore.BotStore;
  const bot = yield* store.getByHandle(route.handle);
  if (bot === null) return HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });
  if (route.kind === "speech") return yield* speak(bot, request);
  if (route.kind === "transcribe") return yield* listen(bot, request);
  if (route.kind === "avatar-error") return yield* reportAvatarError(bot, request);
  const threadId = yield* BotRuntime.createBotThread(bot);
  return yield* HttpServerResponse.json({ threadId }, { status: 201, headers: NO_STORE });
});

export const layer = Layer.mergeAll(
  HttpRouter.add("GET", "/api/bots", handle),
  HttpRouter.add("GET", "/api/bots/*", handle),
  HttpRouter.add("PATCH", "/api/bots/*", botSettings("PATCH")),
  HttpRouter.add("DELETE", "/api/bots/*", botSettings("DELETE")),
  HttpRouter.add("POST", "/api/bots", createBot),
  HttpRouter.add("POST", "/api/bots/*", createThread),
);
