import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/** Where the server build copies `packages/bots/avatars`, next to the bundled server chunks. */
export const BUNDLED_AVATARS_DIR = "bot-avatars";

/**
 * Avatar files come from the bot's own `avatar/` folder, then the bundled library
 * (`packages/bots/avatars/<character>/`, or its copy in the built server's `bot-avatars/`).
 * Cubism Core is fetched into `<T3 home>/bots/.cubism/` on first use.
 */
export const CUBISM_CORE_FILE = "live2dcubismcore.min.js";
const DEFAULT_CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
const MAX_CORE_BYTES = 4 * 1024 * 1024;

const libraryRoots = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fromEnv = yield* Config.String("T3_BOT_AVATAR_LIBRARY").pipe(
    Config.option,
    Effect.orElseSucceed(() => undefined),
  );
  const roots: Array<string> = [];
  if (fromEnv !== undefined && fromEnv._tag === "Some" && fromEnv.value.trim().length > 0) {
    roots.push(path.resolve(fromEnv.value.trim()));
  }
  // The built server, including the packaged desktop app, which ships no `packages/` tree.
  roots.push(path.resolve(import.meta.dirname, BUNDLED_AVATARS_DIR));
  // Source (apps/server/src/bots) and a built server inside a checkout (apps/server/dist).
  roots.push(path.resolve(import.meta.dirname, "../../../../packages/bots/avatars"));
  roots.push(path.resolve(import.meta.dirname, "../../../packages/bots/avatars"));
  return roots;
});

const inside = (path: Path.Path, root: string, file: string) => {
  const absolute = path.resolve(root, file);
  return absolute.startsWith(`${root}${path.sep}`) ? absolute : null;
};

const firstExisting = Effect.fn("BotAvatarFiles.firstExisting")(function* (
  candidates: ReadonlyArray<string | null>,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    if (info._tag === "Some" && info.value.type === "File") return candidate;
  }
  return null;
});

const downloadCore = Effect.fn("BotAvatarFiles.downloadCore")(
  function* (target: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configured = yield* Config.String("T3_BOT_CUBISM_CORE_URL").pipe(
      Config.option,
      Effect.orElseSucceed(() => undefined),
    );
    const url =
      configured !== undefined && configured._tag === "Some" && configured.value.trim().length > 0
        ? configured.value.trim()
        : DEFAULT_CORE_URL;
    if (url === "off") return null;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url));
    if (response.status !== 200) {
      yield* Effect.logWarning("Cubism Core download failed.", { status: response.status });
      return null;
    }
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    const head = new TextDecoder().decode(bytes.subarray(0, 400));
    if (
      bytes.length === 0 ||
      bytes.length > MAX_CORE_BYTES ||
      !head.includes("Live2D Cubism Core")
    ) {
      yield* Effect.logWarning("Cubism Core download was not the Core script.", {
        bytes: bytes.length,
      });
      return null;
    }
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    const partial = `${target}.${process.pid}.${yield* Clock.currentTimeMillis}.part`;
    yield* fs.writeFile(partial, bytes);
    yield* fs.rename(partial, target);
    yield* Effect.logInfo("Cubism Core downloaded for the bot avatars.", { bytes: bytes.length });
    return target;
  },
  Effect.timeout(Duration.seconds(30)),
);

/** The file to serve for `/api/bots/<handle>/avatar/<relativePath>`, or null. */
export const resolveAvatarFile = Effect.fn("BotAvatarFiles.resolve")(function* (input: {
  readonly handle: string;
  readonly character: string;
  readonly memoryRoot: string;
  readonly relativePath: string;
}) {
  const path = yield* Path.Path;
  const own = path.join(input.memoryRoot, "avatar");
  const roots = yield* libraryRoots;
  const shared = path.join(path.dirname(input.memoryRoot), ".cubism");
  const isCore = input.relativePath === CUBISM_CORE_FILE;
  // A chosen character preset is explicit; a same-named bundled bot is only a fallback.
  const libraryNames = [...new Set([input.character, input.handle])];
  const found = yield* firstExisting([
    inside(path, own, input.relativePath),
    ...libraryNames.flatMap((library) =>
      roots.map((root) => inside(path, path.join(root, library), input.relativePath)),
    ),
    isCore ? path.join(shared, CUBISM_CORE_FILE) : null,
  ]);
  if (found !== null || !isCore) return found;
  // Two docks may ask at once; the write goes through a temp file and a rename, so that is safe.
  return yield* downloadCore(path.join(shared, CUBISM_CORE_FILE)).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.catchCause((cause) =>
      Effect.logWarning("Cubism Core download failed.", { cause }).pipe(Effect.as(null)),
    ),
  );
});
