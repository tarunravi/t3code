import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as BotAvatarFiles from "./BotAvatarFiles.ts";

const noDownload = ConfigProvider.fromUnknown({ T3_BOT_CUBISM_CORE_URL: "off" });

describe("bot avatar files", () => {
  it.layer(NodeServices.layer)("resolve", (it) => {
    it.effect("serves Lumi and Kai from the bundled library, and a bot's own file first", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-avatars-" });
        for (const handle of ["lumi", "kai"]) {
          const found = yield* BotAvatarFiles.resolveAvatarFile({
            handle,
            memoryRoot: path.join(home, "bots", handle),
            relativePath: "model/model3.json",
          });
          assert.isNotNull(found);
          assert.include(found ?? "", path.join("packages", "bots", "avatars", handle, "model"));
          const model = JSON.parse(yield* fs.readFileString(found ?? "")) as {
            FileReferences: { Moc: string; Textures: Array<string> };
          };
          const dir = path.dirname(found ?? "");
          assert.isTrue(yield* fs.exists(path.join(dir, model.FileReferences.Moc)));
          for (const texture of model.FileReferences.Textures) {
            assert.isTrue(yield* fs.exists(path.join(dir, texture)));
          }
        }
        const own = path.join(home, "bots", "lumi", "avatar", "model");
        yield* fs.makeDirectory(own, { recursive: true });
        yield* fs.writeFileString(path.join(own, "model3.json"), "{}");
        const override = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "lumi",
          memoryRoot: path.join(home, "bots", "lumi"),
          relativePath: "model/model3.json",
        });
        assert.strictEqual(override, path.join(own, "model3.json"));
        const nobody = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "nova",
          memoryRoot: path.join(home, "bots", "nova"),
          relativePath: "model/model3.json",
        });
        assert.isNull(nobody);
      }).pipe(Effect.scoped),
    );

    it.effect("uses the shared Cubism Core copy and does not download when turned off", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-core-" });
        const input = {
          handle: "lumi",
          memoryRoot: path.join(home, "bots", "lumi"),
          relativePath: BotAvatarFiles.CUBISM_CORE_FILE,
        };
        assert.isNull(yield* BotAvatarFiles.resolveAvatarFile(input));
        const shared = path.join(home, "bots", ".cubism");
        yield* fs.makeDirectory(shared, { recursive: true });
        yield* fs.writeFileString(path.join(shared, BotAvatarFiles.CUBISM_CORE_FILE), "core");
        assert.strictEqual(
          yield* BotAvatarFiles.resolveAvatarFile(input),
          path.join(shared, BotAvatarFiles.CUBISM_CORE_FILE),
        );
      }).pipe(Effect.scoped, Effect.provide(ConfigProvider.layer(noDownload))),
    );
  });
});
