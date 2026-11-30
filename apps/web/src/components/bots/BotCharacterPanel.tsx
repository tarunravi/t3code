import { poseForActivity } from "@t3tools/bots/avatar";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Mic, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { useThreadShell } from "~/state/entities";

import { BotAvatar } from "./BotAvatar.tsx";
import { BotSettingsForm } from "./BotSettingsForm.tsx";
import { composerCaretPoint, faceOf, GAZE_AHEAD, gazeTowards } from "./botGaze.ts";
import { activityOf, statusText } from "./botPose.ts";
import { botForThread, useBotRegistry } from "./botRegistry.ts";
import { unlockAudio } from "./botSpeech.ts";
import { setVoiceMode, useBotView } from "./botViewStore.ts";
import type { GazePoint } from "./live2dMount.ts";

/** After this long without typing, the character looks ahead again. */
const GAZE_IDLE_MS = 2500;

/**
 * While the user types in the composer, the character looks at the caret; it
 * looks ahead again once typing stops. Reduced motion keeps it looking ahead.
 */
function useCaretGaze(face: () => DOMRect | null): () => GazePoint {
  const gazeRef = useRef<GazePoint>(GAZE_AHEAD);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows document selection changes, which React does not own
  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let idle: ReturnType<typeof setTimeout> | null = null;
    const follow = () => {
      if (reducedMotion.matches) return;
      const caret = composerCaretPoint(document.getSelection());
      const rect = face();
      if (caret === null || rect === null) return;
      gazeRef.current = gazeTowards(caret, faceOf(rect), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (idle !== null) clearTimeout(idle);
      idle = setTimeout(() => {
        gazeRef.current = GAZE_AHEAD;
      }, GAZE_IDLE_MS);
    };
    const settle = () => {
      if (reducedMotion.matches) gazeRef.current = GAZE_AHEAD;
    };
    document.addEventListener("selectionchange", follow);
    reducedMotion.addEventListener("change", settle);
    return () => {
      document.removeEventListener("selectionchange", follow);
      reducedMotion.removeEventListener("change", settle);
      if (idle !== null) clearTimeout(idle);
    };
  }, [face, gazeRef]);
  return () => gazeRef.current;
}

/**
 * The bot's Live2D character as a right-panel tab beside its chat: the avatar,
 * its status, voice mode and the bot's settings.
 */
export function BotCharacterPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const shell = useThreadShell(props.threadRef);
  const bots = useBotRegistry();
  const { voiceMode } = useBotView();
  const [editing, setEditing] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [readFace] = useState(() => () => stageRef.current?.getBoundingClientRect() ?? null);
  const gaze = useCaretGaze(readFace);
  if (shell === null) return null;
  const thread = shell.source;
  const bot = botForThread(bots, thread.id, thread.managedByBotId);
  if (bot === null) return null;
  // The pose is how recent this thread's last activity is.
  // oxlint-disable-next-line react/purity -- compares those timestamps with the current time
  const nowMs = Date.now();
  const activity = activityOf(thread);
  const pose = poseForActivity(activity, nowMs);

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-background"
      aria-label={gt("{name}'s character", { name: bot.name })}
      data-bot-character-panel
    >
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <p
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
          data-character={pose.character}
        >
          {statusText(gt, pose, activity)}
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt("Voice mode")}
          aria-pressed={voiceMode}
          onClick={() => {
            // A click lets the page play the bot's voice later.
            unlockAudio();
            setVoiceMode(!voiceMode);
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
      </div>
      {editing ? (
        <div className="min-h-0 overflow-y-auto border-b border-border">
          <BotSettingsForm bot={bot} onDone={() => setEditing(false)} />
        </div>
      ) : null}
      {/* Voice mode shows the character in the middle of the window instead. */}
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        {voiceMode ? (
          <p className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
            {gt("{name} is in voice mode.", { name: bot.name })}
          </p>
        ) : (
          <BotAvatar bot={bot} pose={pose} gaze={gaze} />
        )}
      </div>
    </section>
  );
}
