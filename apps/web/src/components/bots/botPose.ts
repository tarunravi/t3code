import type { AvatarPose, ThreadActivity } from "@t3tools/bots/avatar";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { useGT } from "gt-react";

export function activityOf(thread: OrchestrationV2ThreadShell): ThreadActivity {
  const assistantAt =
    thread.latestVisibleMessage?.role === "assistant"
      ? DateTime.toEpochMillis(thread.latestVisibleMessage.updatedAt)
      : null;
  return {
    status: thread.status,
    activityRunStatus: thread.activityRunStatus ?? null,
    pendingRequestKind: thread.pendingRuntimeRequest?.kind ?? null,
    pendingBackgroundWork: (thread.pendingBackgroundTasks?.length ?? 0) > 0,
    lastErrorClass: thread.lastErrorClass ?? null,
    assistantFinishedAtMs: assistantAt,
    lastActivityAtMs: DateTime.toEpochMillis(thread.updatedAt),
  };
}

/**
 * Plain words for the pose. "error" means the thread's latest turn failed; it
 * stays until the next turn succeeds, so it says so rather than a bare state.
 */
export function statusText(
  gt: ReturnType<typeof useGT>,
  pose: AvatarPose,
  activity: ThreadActivity,
): string {
  if (activity.lastErrorClass === "usage_limit") return gt("Resting: usage limit reached");
  if (pose.character === "error") return gt("Last turn failed");
  if (pose.character === "thinking") return gt("Thinking");
  if (pose.character === "speaking") return gt("Replied");
  if (pose.expression === "sleepy") return gt("Resting");
  return gt("Idle");
}
