import { poseForActivity, type ThreadActivity } from "@t3tools/bots/avatar";
import { avatarModelUrlPath } from "@t3tools/bots/avatarModel";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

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
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<Live2DHandle | null>(null);
  const [live, setLive] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the Cubism canvas against the model URL
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || bot === null || bot.modelPath === null || collapsed) return;
    const modelPath = bot.modelPath;
    const modelUrlPath = avatarModelUrlPath(bot.handle, modelPath);
    const modelUrl = modelUrlPath.startsWith("/")
      ? resolvePrimaryEnvironmentHttpUrl(modelUrlPath)
      : modelUrlPath;
    const coreScriptUrl =
      bot.coreScriptUrl ??
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${bot.handle}/avatar/live2dcubismcore.min.js`);
    let cancelled = false;
    void mountLive2D({ canvas, modelUrl, coreScriptUrl }).then((handle) => {
      if (cancelled || handle === null) {
        handle?.destroy();
        canvas.hidden = handle === null;
        return;
      }
      canvas.hidden = false;
      handleRef.current = handle;
      setLive(true);
    });
    return () => {
      cancelled = true;
      handleRef.current?.destroy();
      handleRef.current = null;
      setLive(false);
    };
  }, [bot, collapsed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the current expression onto the mounted model
  useEffect(() => {
    handleRef.current?.setExpression(pose.expression);
    handleRef.current?.setMouth(pose.mouthOpen);
  }, [pose.expression, pose.mouthOpen]);

  if (bot === null) return null;

  const label = collapsed
    ? gt("Show {name}", { name: bot.name })
    : gt("Hide {name}", { name: bot.name });

  return (
    <aside
      className={
        collapsed
          ? "flex h-full w-16 shrink-0 flex-col border-l border-border bg-background"
          : "flex h-full w-60 shrink-0 flex-col border-l border-border bg-background"
      }
      aria-label={bot.name}
    >
      <div className="flex items-center justify-end p-1">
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
        <canvas ref={canvasRef} hidden className="absolute inset-0 h-full w-full" />
      </div>
      {collapsed ? null : (
        <p className="px-3 pb-3 text-center text-xs text-muted-foreground">{pose.character}</p>
      )}
    </aside>
  );
}
