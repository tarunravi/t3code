import { voiceIdAllowed } from "./voice.ts";

/**
 * Per-bot settings a user may change without touching the database. Each field
 * is optional; `null` clears it. Unknown fields are refused so a typo is not
 * silently ignored.
 */
export interface BotSettingsPatch {
  readonly preferredModel?: { readonly instanceId: string; readonly model: string } | null;
  readonly dailyTokenCap?: number | null;
  readonly modelPath?: string | null;
  /** `true` stars this bot as the parent (main) bot; the others lose the star. */
  readonly main?: true;
  /** xAI voice id the bot speaks with (for example `ara`, `rex`); null goes back to the default. */
  readonly voice?: string | null;
}

export type BotSettingsPatchResult =
  | { readonly ok: true; readonly patch: BotSettingsPatch }
  | { readonly ok: false; readonly error: string };

const FIELDS = new Set(["preferredModel", "dailyTokenCap", "modelPath", "main", "voice"]);
const MAX_TEXT = 512;
const MAX_CAP = 1_000_000_000;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > MAX_TEXT ? null : trimmed;
}

/** A Cubism path is bot-relative or an http(s) URL. It may not climb out of the bot directory. */
function modelPathAllowed(value: string): boolean {
  if (/^https?:\/\//iu.test(value)) return true;
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  return !value.split("/").some((part) => part === "..");
}

export function parseBotSettingsPatch(body: unknown): BotSettingsPatchResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Send a JSON object." };
  }
  const input = body as Record<string, unknown>;
  const unknown = Object.keys(input).filter((key) => !FIELDS.has(key));
  if (unknown.length > 0) return { ok: false, error: `Unknown field: ${unknown.join(", ")}.` };
  const patch: {
    preferredModel?: { readonly instanceId: string; readonly model: string } | null;
    dailyTokenCap?: number | null;
    modelPath?: string | null;
    main?: true;
    voice?: string | null;
  } = {};

  if ("preferredModel" in input) {
    const value = input.preferredModel;
    if (value === null) patch.preferredModel = null;
    else {
      const record =
        typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
      const instanceId = text(record?.instanceId);
      const model = text(record?.model);
      if (instanceId === null || model === null) {
        return { ok: false, error: "preferredModel needs instanceId and model, or null." };
      }
      patch.preferredModel = { instanceId, model };
    }
  }

  if ("dailyTokenCap" in input) {
    const value = input.dailyTokenCap;
    if (value === null) patch.dailyTokenCap = null;
    else if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= MAX_CAP
    ) {
      patch.dailyTokenCap = value;
    } else {
      return { ok: false, error: "dailyTokenCap is a whole number of tokens, or null." };
    }
  }

  if ("modelPath" in input) {
    const value = input.modelPath;
    if (value === null) patch.modelPath = null;
    else {
      const path = text(value);
      if (path === null || !modelPathAllowed(path)) {
        return {
          ok: false,
          error: "modelPath is a path inside the bot directory or an http(s) URL, or null.",
        };
      }
      patch.modelPath = path;
    }
  }

  if ("main" in input) {
    // There is always one parent bot, so the star moves; it cannot be cleared.
    if (input.main !== true) return { ok: false, error: "main can only be true." };
    patch.main = true;
  }

  if ("voice" in input) {
    const value = input.voice;
    if (value === null) patch.voice = null;
    else if (typeof value === "string" && voiceIdAllowed(value.trim())) patch.voice = value.trim();
    else return { ok: false, error: "voice is an xAI voice id such as ara or rex, or null." };
  }

  return { ok: true, patch };
}
