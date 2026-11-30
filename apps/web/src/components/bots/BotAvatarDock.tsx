import { poseForActivity } from "@t3tools/bots/avatar";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronLeft, ChevronRight, Mic, Settings2 } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";

import { BotAvatar } from "./BotAvatar.tsx";
import { BotSettingsForm } from "./BotSettingsForm.tsx";
import { activityOf, statusText } from "./botPose.ts";
import { botForThread, useBotRegistry } from "./botRegistry.ts";
import { unlockAudio } from "./botSpeech.ts";
import { setVoiceMode, useBotView } from "./botViewStore.ts";

const COLLAPSED_KEY = "t3code:bot-avatar-collapsed";

function readCollapsed(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(COLLAPSED_KEY) === "1";
}

/** The avatar beside a bot's own thread, while the chat is showing. */
export function BotAvatarDock(props: { readonly thread: OrchestrationV2ThreadShell }) {
  const gt = useGT();
  // The pose is how recent this thread's last activity is.
  // oxlint-disable-next-line react/purity -- compares those timestamps with the current time
  const nowMs = Date.now();
  const activity = activityOf(props.thread);
  const pose = poseForActivity(activity, nowMs);
  const bots = useBotRegistry();
  const bot = botForThread(bots, props.thread.id, props.thread.managedByBotId);
  const { voiceMode } = useBotView();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [editing, setEditing] = useState(false);

  // Voice mode puts the avatar in the middle instead, so the dock steps aside.
  if (bot === null || voiceMode) return null;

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
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt("Voice mode")}
              onClick={() => {
                // A click lets the page play the bot's voice later.
                unlockAudio();
                setVoiceMode(true);
              }}
            >
              <Mic />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt("{name} settings", { name: bot.name })}
              aria-pressed={editing}
              onClick={() => setEditing(!editing)}
            >
              <Settings2 />
            </Button>
          </>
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
      <div className="relative mx-2 flex min-h-0 flex-1">
        {collapsed ? null : <BotAvatar bot={bot} pose={pose} />}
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
