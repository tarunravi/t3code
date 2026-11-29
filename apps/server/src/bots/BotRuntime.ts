import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";
import { LUMI_HANDLE, lumiMemory, lumiRolePrompt } from "./mainBot.ts";

export const databasePath = (baseDir: string, join: (left: string, ...rest: string[]) => string) =>
  join(baseDir, "bots", "bots.sqlite");

export const ensureMainBot = Effect.fn("BotRuntime.ensureMainBot")(function* () {
  const store = yield* BotStore.BotStore;
  const memory = yield* BotMemory.BotMemory;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const existing = yield* store.getByHandle(LUMI_HANDLE);
  if (existing !== null) return existing;
  const root = path.join(config.baseDir, "bots", LUMI_HANDLE);
  const bot = yield* store.create({
    handle: LUMI_HANDLE,
    name: "Lumi",
    rolePrompt: lumiRolePrompt,
    main: true,
    character: "lumi",
    memoryRoot: root,
    modelPath: "avatar/model/model3.json",
    dailyTokenCap: null,
    sealed: false,
  });
  yield* memory.write(bot, "IDENTITY.md", lumiRolePrompt);
  yield* memory.write(bot, "AGENTS.md", lumiRolePrompt);
  yield* memory.write(bot, "MEMORY.md", lumiMemory);
  yield* memory.write(
    bot,
    "playbooks/morning.md",
    "# Morning\n\nOne useful sentence about yesterday. Do not start coding.\n",
  );
  return bot;
});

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
