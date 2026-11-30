import { mouthOpenFromSamples } from "./lipSync.ts";

/** Threebot's character states. The Cubism panel is driven from these. */
export const CHARACTER_STATES = ["idle", "thinking", "speaking", "error"] as const;
export type CharacterState = (typeof CHARACTER_STATES)[number];

export const AVATAR_EXPRESSIONS = [
  "neutral",
  "thinking",
  "focused",
  "happy",
  "worried",
  "questioning",
  "surprised",
  "apologetic",
  "sleepy",
  "smug",
] as const;
export type AvatarExpression = (typeof AVATAR_EXPRESSIONS)[number];

export const AVATAR_MOTIONS = ["idle", "wave", "typing"] as const;
export type AvatarMotion = (typeof AVATAR_MOTIONS)[number];

const APPROVAL_KINDS = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
  "user_input",
  "auth_refresh",
]);

const LIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const HAPPY_WINDOW_MS = 20_000;
const SLEEPY_AFTER_MS = 10 * 60_000;

export interface ThreadActivity {
  readonly status: string;
  readonly activityRunStatus: "preparing" | "starting" | "running" | "waiting" | null;
  readonly pendingRequestKind: string | null;
  readonly pendingBackgroundWork: boolean;
  readonly lastErrorClass: string | null;
  readonly assistantFinishedAtMs: number | null;
  readonly lastActivityAtMs: number | null;
}

export interface AvatarPose {
  readonly character: CharacterState;
  readonly expression: AvatarExpression;
  readonly motion: AvatarMotion;
  /** 0 when silent. A TTS stub sets this from PCM samples. */
  readonly mouthOpen: number;
}

export function isAvatarExpression(value: string): value is AvatarExpression {
  return (AVATAR_EXPRESSIONS as readonly string[]).includes(value);
}

/** Whether the thread's turn is still running, so its replies are not final yet. */
export function activityIsLive(activity: ThreadActivity): boolean {
  return (
    (activity.activityRunStatus !== null && LIVE.has(activity.activityRunStatus)) ||
    LIVE.has(activity.status)
  );
}

/** Maps orchestrator activity onto Threebot's four character states. */
export function characterFromActivity(activity: ThreadActivity, nowMs: number): CharacterState {
  if (activity.lastErrorClass !== null || activity.status === "failed") return "error";
  if (
    activity.assistantFinishedAtMs !== null &&
    nowMs - activity.assistantFinishedAtMs <= HAPPY_WINDOW_MS &&
    !activityIsLive(activity)
  ) {
    return "speaking";
  }
  if (
    activityIsLive(activity) ||
    (activity.pendingRequestKind !== null && APPROVAL_KINDS.has(activity.pendingRequestKind))
  ) {
    return "thinking";
  }
  return "idle";
}

/**
 * Expression and motion for a character state. Approval, tool use, rate limits,
 * and a long idle refine the face without inventing a fifth character state.
 */
export function poseForActivity(
  activity: ThreadActivity,
  nowMs: number,
  samples?: ArrayLike<number>,
): AvatarPose {
  const character = characterFromActivity(activity, nowMs);
  const mouthOpen = samples === undefined ? 0 : mouthOpenFromSamples(samples);
  if (activity.lastErrorClass === "usage_limit") {
    return { character: "error", expression: "apologetic", motion: "idle", mouthOpen };
  }
  if (character === "error") {
    return { character, expression: "worried", motion: "idle", mouthOpen };
  }
  if (activity.pendingRequestKind !== null && APPROVAL_KINDS.has(activity.pendingRequestKind)) {
    return { character: "thinking", expression: "questioning", motion: "idle", mouthOpen };
  }
  if (
    character === "thinking" &&
    (activity.pendingBackgroundWork || activity.pendingRequestKind === "dynamic_tool_call")
  ) {
    return { character, expression: "focused", motion: "typing", mouthOpen };
  }
  if (character === "thinking") {
    return { character, expression: "thinking", motion: "idle", mouthOpen };
  }
  if (character === "speaking") {
    // A finished reply waves (a rig without a Wave nods); the motion plays once per change.
    return { character, expression: "happy", motion: "wave", mouthOpen };
  }
  if (activity.lastActivityAtMs !== null && nowMs - activity.lastActivityAtMs >= SLEEPY_AFTER_MS) {
    return { character: "idle", expression: "sleepy", motion: "idle", mouthOpen };
  }
  return { character: "idle", expression: "neutral", motion: "idle", mouthOpen };
}

/**
 * What a pose expression looks like on a rig that lacks it. The bundled rigs ship
 * neutral, smile, happy, sad, angry, surprised, blush, smug and sleepy; asking
 * for a missing name used to fail silently and keep the last face.
 */
const EXPRESSION_FALLBACKS: Readonly<Record<AvatarExpression, readonly string[]>> = {
  neutral: ["neutral"],
  // Not smug: its half-shut eyes, raised brow and sideways eyeballs read as a broken face mid-turn.
  thinking: ["neutral"],
  focused: ["neutral"],
  happy: ["happy", "smile"],
  worried: ["sad", "surprised"],
  questioning: ["surprised", "neutral"],
  surprised: ["surprised"],
  apologetic: ["sad", "neutral"],
  sleepy: ["sleepy", "neutral"],
  smug: ["smug", "smile"],
};

/**
 * The rig expression to show for `expression`: the name itself when the rig has
 * it, else the closest one it has, else null. An empty list means the rig's
 * expressions are unknown, so the first fallback is tried.
 */
export function rigExpressionFor(expression: string, available: readonly string[]): string | null {
  const has = (name: string) => available.length === 0 || available.includes(name);
  if (available.includes(expression)) return expression;
  const fallbacks = isAvatarExpression(expression) ? EXPRESSION_FALLBACKS[expression] : [];
  return fallbacks.find(has) ?? (available.length === 0 ? expression : null);
}

/**
 * The motion group to play for a pose motion, or null for none. "idle" is the
 * rig's own loop; a rig without a Wave nods instead; nothing animates "typing".
 */
export function rigMotionFor(motion: string, groups: readonly string[]): string | null {
  if (motion === "wave") {
    if (groups.includes("Wave")) return "Wave";
    return groups.includes("Nod") ? "Nod" : null;
  }
  return null;
}
