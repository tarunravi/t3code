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
    return { character, expression: "happy", motion: "idle", mouthOpen };
  }
  if (activity.lastActivityAtMs !== null && nowMs - activity.lastActivityAtMs >= SLEEPY_AFTER_MS) {
    return { character: "idle", expression: "sleepy", motion: "idle", mouthOpen };
  }
  return { character: "idle", expression: "neutral", motion: "idle", mouthOpen };
}
