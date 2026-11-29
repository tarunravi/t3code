import { poseForActivity, type AvatarPose, type ThreadActivity } from "@t3tools/bots/avatar";
import { avatarModelUrlPath } from "@t3tools/bots/avatarModel";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { ChevronLeft, ChevronRight, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

import { BotSettingsForm } from "./BotSettingsForm.tsx";
import { botForThread, useBotRegistry } from "./botRegistry.ts";
import { mountLive2D, type Live2DHandle } from "./live2dMount.ts";

const COLLAPSED_KEY = "t3code:bot-avatar-collapsed";

const FACE: Record<string, string> = {
  neutral: "bg-muted",
  thinking: "bg-muted",
  focused: "bg-muted",
  happy: "bg-muted",
  worried: "bg-muted",
  questioning: "bg-muted",
  surprised: "bg-muted",
  apologetic: "bg-muted",
  sleepy: "bg-secondary",
  smug: "bg-muted",
};

function readCollapsed(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(COLLAPSED_KEY) === "1";
}

function activityOf(thread: OrchestrationV2ThreadShell): ThreadActivity {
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
function statusText(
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

export function BotAvatarDock(props: { readonly thread: OrchestrationV2ThreadShell }) {
  const gt = useGT();
  // The pose is how recent this thread's last activity is.
  // oxlint-disable-next-line react/purity -- compares those timestamps with the current time
  const nowMs = Date.now();
  const activity = activityOf(props.thread);
  const pose = poseForActivity(activity, nowMs);
  const bots = useBotRegistry();
  const bot = botForThread(bots, props.thread.id, props.thread.managedByBotId);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const stageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<Live2DHandle | null>(null);
  const [live, setLive] = useState(false);
  const [editing, setEditing] = useState(false);
  // Remount only when the model itself changes, not on every registry reload.
  const botHandle = bot?.handle ?? null;
  const modelPath = bot?.modelPath ?? null;
  const configuredCoreUrl = bot?.coreScriptUrl ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the Cubism canvas against the model URL
  useEffect(() => {
    const container = stageRef.current;
    if (container === null || botHandle === null || modelPath === null || collapsed) return;
    const modelUrlPath = avatarModelUrlPath(botHandle, modelPath);
    const modelUrl = modelUrlPath.startsWith("/")
      ? resolvePrimaryEnvironmentHttpUrl(modelUrlPath)
      : modelUrlPath;
    const coreScriptUrl =
      configuredCoreUrl ??
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${botHandle}/avatar/live2dcubismcore.min.js`);
    let cancelled = false;
    void mountLive2D({ container, modelUrl, coreScriptUrl }).then((handle) => {
      if (cancelled || handle === null) {
        handle?.destroy();
        return;
      }
      handleRef.current = handle;
      setLive(true);
    });
    return () => {
      cancelled = true;
      handleRef.current?.destroy();
      handleRef.current = null;
      setLive(false);
    };
  }, [botHandle, modelPath, configuredCoreUrl, collapsed, stageRef, handleRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the current expression onto the mounted model
  useEffect(() => {
    handleRef.current?.setExpression(pose.expression);
    handleRef.current?.setMouth(pose.mouthOpen);
  }, [pose.expression, pose.mouthOpen, handleRef]);

  if (bot === null) return null;

  const label = collapsed
    ? gt("Show {name}", { name: bot.name })
    : gt("Hide {name}", { name: bot.name });

  // The window's panel controls sit fixed over the top-right corner, so the dock starts below them.
  return (
    <aside
      className={
        collapsed
          ? "flex h-full w-16 shrink-0 flex-col border-l border-border bg-background pt-(--workspace-topbar-height)"
          : "flex h-full w-60 shrink-0 flex-col border-l border-border bg-background pt-(--workspace-topbar-height)"
      }
      aria-label={bot.name}
    >
      <div className="flex items-center justify-end gap-0.5 p-1">
        {collapsed ? null : (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("{name} settings", { name: bot.name })}
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            <Settings2 />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={() => {
            const next = !collapsed;
            setCollapsed(next);
            localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
          }}
        >
          {collapsed ? <ChevronLeft /> : <ChevronRight />}
        </Button>
      </div>
      <div className="relative mx-2 flex min-h-0 flex-1 items-center justify-center overflow-hidden">
        {live ? null : (
          <div
            className={`flex h-24 w-16 flex-col items-center justify-center rounded-full ${FACE[pose.expression] ?? FACE.neutral}`}
            data-expression={pose.expression}
            data-character={pose.character}
          >
            <span className="text-xs text-foreground">{bot.name.slice(0, 1)}</span>
          </div>
        )}
        <div ref={stageRef} className="absolute inset-0" />
      </div>
      {collapsed ? null : editing ? (
        <BotSettingsForm bot={bot} onDone={() => setEditing(false)} />
      ) : (
        <p
          className="px-3 pb-3 text-center text-xs text-muted-foreground"
          data-character={pose.character}
        >
          {statusText(gt, pose, activity)}
        </p>
      )}
    </aside>
  );
}
