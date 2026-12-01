/** The built-in characters' Cubism model, relative to each bot's own directory. */
export const LUMI_AVATAR_MODEL_PATH = "avatar/model/model3.json";
export const KAI_AVATAR_MODEL_PATH = "avatar/model/model3.json";

const BUILTIN_MODEL_PATHS: Readonly<Record<string, string>> = {
  lumi: LUMI_AVATAR_MODEL_PATH,
  kai: KAI_AVATAR_MODEL_PATH,
};

const envName = (handle: string) =>
  `T3_BOT_AVATAR_MODEL_${handle.replace(/[^A-Za-z0-9]/gu, "_").toUpperCase()}`;

/**
 * A stored path that is not the built-in default wins. Otherwise the homeserver
 * env `T3_BOT_AVATAR_MODEL_<HANDLE>` wins. Lumi and Kai characters then fall back
 * to their bundled model. Other bots stay unset. This is a Cubism file path, not an LLM.
 */
export function avatarModelPath(input: {
  readonly handle: string;
  readonly character: string;
  readonly configured: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string | null {
  const builtin = BUILTIN_MODEL_PATHS[input.character] ?? null;
  const configured = input.configured?.trim() || null;
  if (configured !== null && configured !== builtin) return configured;
  const fromEnv = input.env[envName(input.handle)]?.trim();
  if (fromEnv) return fromEnv;
  return configured ?? builtin;
}

/**
 * Where the panel fetches a model path from. Paths are relative to the bot's
 * directory and the server serves only its `avatar/` folder at
 * `/api/bots/<handle>/avatar/<file>`, so a leading `avatar/` is dropped. An
 * absolute http(s) URL is used as is.
 */
export function avatarModelUrlPath(handle: string, modelPath: string): string {
  if (/^https?:\/\//iu.test(modelPath)) return modelPath;
  const relative = modelPath.replace(/^\.?\/+/u, "").replace(/^avatar\//u, "");
  return `/api/bots/${handle}/avatar/${relative}`;
}
