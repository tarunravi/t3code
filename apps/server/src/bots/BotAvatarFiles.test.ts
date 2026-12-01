import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  BUNDLED_BOT_AVATARS_DIR,
  stageBundledBotAvatars,
} from "../../../../scripts/lib/bot-avatars.ts";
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
            character: handle,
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
        const renamed = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "nova",
          character: "lumi",
          memoryRoot: path.join(home, "bots", "nova"),
          relativePath: "model/model3.json",
        });
        assert.include(renamed ?? "", path.join("packages", "bots", "avatars", "lumi", "model"));
        const conflicting = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "kai",
          character: "lumi",
          memoryRoot: path.join(home, "bots", "kai"),
          relativePath: "model/model3.json",
        });
        assert.include(
          conflicting ?? "",
          path.join("packages", "bots", "avatars", "lumi", "model"),
        );
        const own = path.join(home, "bots", "lumi", "avatar", "model");
        yield* fs.makeDirectory(own, { recursive: true });
        yield* fs.writeFileString(path.join(own, "model3.json"), "{}");
        const override = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "lumi",
          character: "lumi",
          memoryRoot: path.join(home, "bots", "lumi"),
          relativePath: "model/model3.json",
        });
        assert.strictEqual(override, path.join(own, "model3.json"));
        const nobody = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "nova",
          character: "custom",
          memoryRoot: path.join(home, "bots", "nova"),
          relativePath: "model/model3.json",
        });
        assert.isNull(nobody);
      }).pipe(Effect.scoped),
    );

    it.effect("searches a character in every library root before any handle fallback", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-home-" });
        const libraryRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-library-" });
        const handleModel = path.join(libraryRoot, "kai", "model");
        yield* fs.makeDirectory(handleModel, { recursive: true });
        yield* fs.writeFileString(path.join(handleModel, "model3.json"), "{}");
        const library = ConfigProvider.fromUnknown({ T3_BOT_AVATAR_LIBRARY: libraryRoot });

        const found = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "kai",
          character: "lumi",
          memoryRoot: path.join(home, "bots", "kai"),
          relativePath: "model/model3.json",
        }).pipe(Effect.provide(ConfigProvider.layer(library)));

        assert.include(
          found ?? "",
          path.join("packages", "bots", "avatars", "lumi", "model", "model3.json"),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("serves a seeded bot from the avatars the server build stages into its dist", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // A packaged app has only apps/server/dist, so the staged copy is the only library.
        const dist = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-dist-" });
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-home-" });
        const repoRoot = path.resolve(import.meta.dirname, "../../../..");
        yield* stageBundledBotAvatars({ repoRoot, serverDistDir: dist });
        const library = ConfigProvider.fromUnknown({
          T3_BOT_AVATAR_LIBRARY: path.join(dist, BUNDLED_BOT_AVATARS_DIR),
        });
        const found = yield* BotAvatarFiles.resolveAvatarFile({
          handle: "lumi",
          character: "lumi",
          memoryRoot: path.join(home, "bots", "lumi"),
          relativePath: "model/model3.json",
        }).pipe(Effect.provide(ConfigProvider.layer(library)));
        assert.strictEqual(
          found,
          path.join(dist, BUNDLED_BOT_AVATARS_DIR, "lumi", "model", "model3.json"),
        );
        assert.strictEqual(BotAvatarFiles.BUNDLED_AVATARS_DIR, BUNDLED_BOT_AVATARS_DIR);
      }).pipe(Effect.scoped),
    );

    it.effect("uses the shared Cubism Core copy and does not download when turned off", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-core-" });
        const input = {
          handle: "lumi",
          character: "lumi",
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
