import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/** The seeded bots whose Live2D models every build must ship. */
export const BUNDLED_BOT_HANDLES = ["lumi", "kai"] as const;
/** Matches `BUNDLED_AVATARS_DIR` in apps/server/src/bots/BotAvatarFiles.ts. */
export const BUNDLED_BOT_AVATARS_DIR = "bot-avatars";
export const BOT_AVATAR_SOURCE_DIR = "packages/bots/avatars";

const FileEntry = Schema.Struct({ File: Schema.optional(Schema.String) });
const ModelSettings = Schema.Struct({
  FileReferences: Schema.optional(
    Schema.Struct({
      Moc: Schema.optional(Schema.String),
      Textures: Schema.optional(Schema.Array(Schema.String)),
      Physics: Schema.optional(Schema.String),
      DisplayInfo: Schema.optional(Schema.String),
      Expressions: Schema.optional(Schema.Array(FileEntry)),
      Motions: Schema.optional(Schema.Record(Schema.String, Schema.Array(FileEntry))),
    }),
  ),
});
type ModelSettings = typeof ModelSettings.Type;
const decodeModelSettings = Schema.decodeEffect(Schema.fromJsonString(ModelSettings));

export class IncompleteBundledBotAvatarsError extends Schema.TaggedError<IncompleteBundledBotAvatarsError>()(
  "IncompleteBundledBotAvatarsError",
  { directory: Schema.String, missing: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `Bundled bot avatars are incomplete in ${this.directory}: ${this.missing.join(", ")}`;
  }
}

function referencedFiles(settings: ModelSettings): ReadonlyArray<string> {
  const refs = settings.FileReferences ?? {};
  return [
    refs.Moc,
    ...(refs.Textures ?? []),
    refs.Physics,
    refs.DisplayInfo,
    ...(refs.Expressions ?? []).map((expression) => expression.File),
    ...Object.values(refs.Motions ?? {}).flatMap((group) => group.map((motion) => motion.File)),
  ].filter((file): file is string => typeof file === "string" && file.length > 0);
}

/**
 * Files a seeded bot's model needs but `avatarsDir` lacks, as paths relative to it. Empty when
 * every seeded bot's `model/model3.json` and each file it references are present.
 */
export const missingBundledBotAvatarFiles = Effect.fn("missingBundledBotAvatarFiles")(function* (
  avatarsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const missing: string[] = [];
  for (const handle of BUNDLED_BOT_HANDLES) {
    const modelRelative = path.join(handle, "model", "model3.json");
    const modelPath = path.join(avatarsDir, modelRelative);
    if (!(yield* fs.exists(modelPath))) {
      missing.push(modelRelative);
      continue;
    }
    const settings = yield* decodeModelSettings(yield* fs.readFileString(modelPath));
    for (const file of referencedFiles(settings)) {
      const relative = path.join(handle, "model", file);
      if (!(yield* fs.exists(path.join(avatarsDir, relative)))) missing.push(relative);
    }
  }
  return missing;
});

/**
 * Copies the bundled bot avatars beside the built server chunks. A packaged app ships only
 * `apps/server/dist`, so the server finds them there, not in the source `packages/` tree.
 */
export const stageBundledBotAvatars = Effect.fn("stageBundledBotAvatars")(function* (input: {
  readonly repoRoot: string;
  readonly serverDistDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(input.repoRoot, BOT_AVATAR_SOURCE_DIR);
  const target = path.join(input.serverDistDir, BUNDLED_BOT_AVATARS_DIR);
  yield* fs.remove(target, { recursive: true, force: true });
  yield* fs.makeDirectory(target, { recursive: true });
  for (const entry of yield* fs.readDirectory(source)) {
    const info = yield* fs.stat(path.join(source, entry));
    if (info.type === "Directory") {
      yield* fs.copy(path.join(source, entry), path.join(target, entry));
    }
  }
  const missing = yield* missingBundledBotAvatarFiles(target);
  if (missing.length > 0) {
    return yield* new IncompleteBundledBotAvatarsError({ directory: target, missing });
  }
  return target;
});
