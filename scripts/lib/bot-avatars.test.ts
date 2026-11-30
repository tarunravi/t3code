import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  BUNDLED_BOT_AVATARS_DIR,
  missingBundledBotAvatarFiles,
  stageBundledBotAvatars,
} from "./bot-avatars.ts";

const repoRoot = new URL("../..", import.meta.url).pathname;

it.layer(NodeServices.layer)("bot-avatars", (it) => {
  it.effect("stages every seeded bot's model and its files into the server dist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dist = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-avatars-dist-" });
      const staged = yield* stageBundledBotAvatars({ repoRoot, serverDistDir: dist });
      assert.strictEqual(staged, path.join(dist, BUNDLED_BOT_AVATARS_DIR));
      assert.deepStrictEqual((yield* fs.readDirectory(staged)).toSorted(), ["kai", "lumi"]);
      assert.deepStrictEqual(yield* missingBundledBotAvatarFiles(staged), []);
    }).pipe(Effect.scoped),
  );

  it.effect("reports a model or a referenced file that is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dist = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-avatars-missing-" });
      const staged = yield* stageBundledBotAvatars({ repoRoot, serverDistDir: dist });
      yield* fs.remove(path.join(staged, "kai"), { recursive: true });
      const model = JSON.parse(
        yield* fs.readFileString(path.join(staged, "lumi", "model", "model3.json")),
      ) as { FileReferences: { Moc: string } };
      yield* fs.remove(path.join(staged, "lumi", "model", model.FileReferences.Moc));
      assert.deepStrictEqual(yield* missingBundledBotAvatarFiles(staged), [
        path.join("lumi", "model", model.FileReferences.Moc),
        path.join("kai", "model", "model3.json"),
      ]);
    }).pipe(Effect.scoped),
  );
});
