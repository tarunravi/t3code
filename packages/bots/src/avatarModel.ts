/** Lumi's Cubism model, relative to her avatar directory. Kai has no default. */
export const LUMI_AVATAR_MODEL_PATH = "avatar/model/model3.json";

const envName = (handle: string) =>
  `T3_BOT_AVATAR_MODEL_${handle.replace(/[^A-Za-z0-9]/gu, "_").toUpperCase()}`;

/**
 * A stored path that is not the built-in default wins. Otherwise the homeserver
 * env `T3_BOT_AVATAR_MODEL_<HANDLE>` wins. Lumi then falls back to her model.
 * Kai stays unset. This is a Cubism file path, not an LLM.
 */
export function avatarModelPath(input: {
  readonly handle: string;
  readonly configured: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string | null {
  const builtin = input.handle === "lumi" ? LUMI_AVATAR_MODEL_PATH : null;
  const configured = input.configured?.trim() || null;
  if (configured !== null && configured !== builtin) return configured;
  const fromEnv = input.env[envName(input.handle)]?.trim();
  if (fromEnv) return fromEnv;
  return configured ?? builtin;
}
