import { poseForActivity } from "@t3tools/bots/avatar";
import type { OrchestrationV2ThreadShell, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { MessageSquareText } from "lucide-react";

import { Button } from "~/components/ui/button";
import { useThreadVisibleTurnItems } from "~/state/entities";

import { BotAvatar } from "./BotAvatar.tsx";
import { activityOf, statusText } from "./botPose.ts";
import { botForThread, useBotRegistry } from "./botRegistry.ts";
import { setVoiceMode, useBotView } from "./botViewStore.ts";

/** Longest caption under the avatar. The full reply is in the chat. */
const CAPTION_CHARS = 280;

function caption(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= CAPTION_CHARS ? flat : `${flat.slice(0, CAPTION_CHARS - 1)}…`;
}

/**
 * Voice-first view of a bot's thread: the avatar fills the conversation area,
 * with the bot's latest line as a caption. The composer stays below, so its
 * microphone (or typing) still talks to the bot. "Show chat" brings the
 * timeline back with the avatar docked beside it.
 */
export function BotStage(props: {
  readonly thread: OrchestrationV2ThreadShell;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const { voiceMode } = useBotView();
  const bot = botForThread(bots, props.thread.id, props.thread.managedByBotId);
  const active = bot !== null && voiceMode;
  const items = useThreadVisibleTurnItems(active ? props.threadRef : null);
  if (!active) return null;
  // The bot's latest answer. The thread shell does not carry its text.
  let latest: { readonly text: string; readonly at: number | null } | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]?.item;
    if (item?.type === "assistant_message" && item.text.trim() !== "") {
      latest = {
        text: item.text,
        at: item.completedAt === null ? null : DateTime.toEpochMillis(item.completedAt),
      };
      break;
    }
  }
  // oxlint-disable-next-line react/purity -- compares the thread's timestamps with the current time
  const nowMs = Date.now();
  const base = activityOf(props.thread);
  const activity = {
    ...base,
    assistantFinishedAtMs: base.assistantFinishedAtMs ?? latest?.at ?? null,
  };
  const pose = poseForActivity(activity, nowMs);
  const line = latest === null ? null : caption(latest.text);

  return (
    <section
      className="absolute inset-0 z-10 flex flex-col items-center bg-background pb-40"
      aria-label={gt("{name} voice mode", { name: bot.name })}
    >
      <div className="relative min-h-0 w-full max-w-xl flex-1 pt-4">
        <BotAvatar bot={bot} pose={pose} size="stage" />
      </div>
      <div className="flex max-w-xl flex-col items-center gap-1 px-6 pt-2 text-center">
        <p className="text-sm font-medium text-foreground">{bot.name}</p>
        <p className="text-xs text-muted-foreground" data-character={pose.character}>
          {statusText(gt, pose, activity)}
        </p>
        {line === null ? (
          <p className="pt-2 text-sm text-muted-foreground">
            {gt("Press the microphone in the composer and talk, or type below.")}
          </p>
        ) : (
          <p className="pt-2 text-base text-foreground">{line}</p>
        )}
        <Button className="mt-2" variant="outline" size="sm" onClick={() => setVoiceMode(false)}>
          <MessageSquareText />
          {gt("Show chat")}
        </Button>
      </div>
    </section>
  );
}
