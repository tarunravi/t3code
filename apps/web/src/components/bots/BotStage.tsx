import { activityIsLive, poseForActivity } from "@t3tools/bots/avatar";
import { plainText } from "@t3tools/bots/voice";
import type { OrchestrationV2ThreadShell, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import {
  AudioLines,
  MessageSquareText,
  Mic,
  PanelRightClose,
  PanelRightOpen,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { useThreadVisibleTurnItems } from "~/state/entities";

import { BotAvatar } from "./BotAvatar.tsx";
import { activityOf, statusText } from "./botPose.ts";
import { botForThread, useBotRegistry } from "./botRegistry.ts";
import { fetchSpeech, playSpeech, unlockAudio, type SpeechPlayback } from "./botSpeech.ts";
import { setCharacterChat, setSpeakReplies, setVoiceMode, useBotView } from "./botViewStore.ts";
import { transcribeClip, VoiceInput, type MicState } from "./botVoiceInput.ts";
import { useCaretGaze } from "./useCaretGaze.ts";

/** Longest caption under the avatar. The full reply is in the chat. */
const CAPTION_CHARS = 280;
/** With the chat column beside the stage, the caption is only a glance at the reply. */
const SHORT_CAPTION_CHARS = 120;
/** A reply older than this when its turn settles is history, not something to say. */
const FRESH_REPLY_MS = 30_000;
/** Wait after a turn settles before speaking its last reply. */
const SETTLE_MS = 700;

function caption(text: string, limit = CAPTION_CHARS): string {
  const flat = plainText(text);
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

/**
 * How a thread shows its bot's character in the middle: `character` when the bot
 * has Character Mode on (character beside the chat), `voice` for the voice stage
 * over the chat, `off` for neither.
 */
export type BotStageMode = "off" | "voice" | "character";

function botStageModeFor(
  bot: { readonly characterMode?: boolean } | null,
  voiceMode: boolean,
): BotStageMode {
  if (bot === null) return "off";
  if (bot.characterMode === true) return "character";
  return voiceMode ? "voice" : "off";
}

export function useBotStageMode(thread: OrchestrationV2ThreadShell | null): BotStageMode {
  const bots = useBotRegistry();
  const { voiceMode } = useBotView();
  if (thread === null) return "off";
  return botStageModeFor(botForThread(bots, thread.id, thread.managedByBotId), voiceMode);
}

interface LatestReply {
  readonly id: string;
  readonly text: string;
  readonly at: number | null;
}

/**
 * Voice-first view of a bot's thread: the avatar reads each new reply aloud,
 * mouth following the audio. Hold to talk or go hands-free; what you say is
 * sent to the thread. "Show chat" brings the timeline back.
 */
export function BotStage(props: {
  readonly thread: OrchestrationV2ThreadShell;
  readonly threadRef: ScopedThreadRef | null;
  /** Sends words heard in voice mode as the next message. False when it could not send. */
  readonly onSendText: (text: string) => boolean;
  /** Character Mode: whether the chat column shows beside the stage. */
  readonly chatShown?: boolean;
  /** Character Mode: room to leave under the stage for a full-width composer. */
  readonly bottomInset?: number;
  /** Character Mode in a narrow window with the chat open: the chat covers the stage. */
  readonly hidden?: boolean;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const { voiceMode, speakReplies } = useBotView();
  const bot = botForThread(bots, props.thread.id, props.thread.managedByBotId);
  const mode = botStageModeFor(bot, voiceMode);
  const active = bot !== null && mode !== "off" && props.hidden !== true;
  const avatarRef = useRef<HTMLDivElement | null>(null);
  const [readFace] = useState(() => () => avatarRef.current?.getBoundingClientRect() ?? null);
  // Character Mode looks at the composer caret while you type, as the side panel does.
  const caretGaze = useCaretGaze(readFace);
  const items = useThreadVisibleTurnItems(active ? props.threadRef : null);
  const [playback, setPlayback] = useState<SpeechPlayback | null>(null);
  const [mic, setMic] = useState<MicState>("off");
  const [handsFree, setHandsFree] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [heard, setHeard] = useState<string | null>(null);
  const spokenRef = useRef(new Set<string>());
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const speakingAllowedRef = useRef(true);
  const inputRef = useRef<VoiceInput | null>(null);
  const sendText = props.onSendText;

  let latest: LatestReply | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]?.item;
    if (item?.type === "assistant_message" && item.text.trim() !== "") {
      latest = {
        id: item.id,
        text: item.text,
        at: item.completedAt === null ? null : DateTime.toEpochMillis(item.completedAt),
      };
      break;
    }
  }

  const botHandle = bot?.handle ?? null;
  // Mid-turn progress notes are assistant messages too; only the last one,
  // once the turn has settled, is the reply worth saying.
  const turnLive = activityIsLive(activityOf(props.thread));
  const replyId = latest?.id ?? null;
  const replyText = latest?.text ?? "";
  const replyAt = latest?.at ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads each new finished reply aloud once
  useEffect(() => {
    if (
      !active ||
      !speakReplies ||
      turnLive ||
      botHandle === null ||
      replyId === null ||
      replyAt === null
    ) {
      return;
    }
    // oxlint-disable-next-line react/purity -- runs in the effect, not during render
    if (spokenRef.current.has(replyId) || replyAt < Date.now() - FRESH_REPLY_MS) return;
    // A beat after the turn settles, so a reply landing just after the status
    // replaces a progress note instead of both being read.
    const timer = setTimeout(() => {
      if (spokenRef.current.has(replyId)) return;
      spokenRef.current.add(replyId);
      // Fetch now, play after any line still playing, so replies never cut each other off.
      const clip = fetchSpeech(botHandle, replyText);
      queueRef.current = queueRef.current.then(async () => {
        const ready = await clip;
        if (ready === null || !speakingAllowedRef.current) return;
        const started = await playSpeech(ready);
        if (started === null) return;
        setPlayback(started);
        await started.finished;
        setPlayback((current) => (current === started ? null : current));
      });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [
    active,
    speakReplies,
    turnLive,
    botHandle,
    replyId,
    replyText,
    replyAt,
    spokenRef,
    queueRef,
    speakingAllowedRef,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets queued lines know voice mode closed or was muted
  useEffect(() => {
    speakingAllowedRef.current = active && speakReplies;
  }, [active, speakReplies, speakingAllowedRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the audio when voice mode closes, is muted or unmounts
  useEffect(() => {
    if (!active || !speakReplies) playback?.stop();
    return () => playback?.stop();
  }, [active, speakReplies, playback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the microphone for this stage
  useEffect(() => {
    if (!active || botHandle === null) return;
    const input = new VoiceInput(
      (clip) => {
        setHearing(true);
        void transcribeClip(botHandle, clip).then((text) => {
          setHearing(false);
          if (text === null) return;
          setHeard(text);
          sendText(text);
        });
      },
      (state) => setMic(state),
    );
    inputRef.current = input;
    return () => {
      input.dispose();
      inputRef.current = null;
      setMic("off");
      setHandsFree(false);
    };
  }, [active, botHandle, inputRef, sendText]);

  // oxlint-disable-next-line react/purity -- compares the thread's timestamps with the current time
  const nowMs = Date.now();
  const base = activityOf(props.thread);
  const activity = {
    ...base,
    assistantFinishedAtMs: base.assistantFinishedAtMs ?? latest?.at ?? null,
  };
  const restingPose = poseForActivity(activity, nowMs);
  const speaking = playback !== null;
  const pose = speaking ? { ...restingPose, character: "speaking" as const } : restingPose;
  const busy = speaking || pose.character === "thinking" || hearing;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands-free stops listening while the bot talks or thinks
  useEffect(() => {
    inputRef.current?.setPaused(busy);
  }, [busy, inputRef]);

  if (!active) return null;
  const line =
    latest === null
      ? null
      : caption(latest.text, props.chatShown === true ? SHORT_CAPTION_CHARS : CAPTION_CHARS);
  const status = speaking
    ? gt("Speaking")
    : hearing
      ? gt("Listening to you")
      : mic === "recording"
        ? gt("Hearing you")
        : statusText(gt, pose, activity);

  const toggleHandsFree = async () => {
    const next = !handsFree;
    const ok = (await inputRef.current?.setHandsFree(next)) ?? false;
    setHandsFree(next && ok);
  };

  const character = mode === "character";
  const micLive = mic === "recording" || handsFree || hearing;
  return (
    <section
      className={cn(
        "group/stage flex flex-col items-center bg-background",
        character
          ? "relative min-h-0 min-w-0 flex-1 overflow-hidden"
          : "absolute inset-0 z-50 pb-40",
      )}
      style={character ? { paddingBottom: props.bottomInset ?? 0 } : undefined}
      aria-label={
        character
          ? gt("{name}'s character", { name: bot.name })
          : gt("{name} voice mode", { name: bot.name })
      }
      data-bot-stage={mode}
    >
      <p
        className="absolute top-3 left-3 z-10 flex items-center gap-1.5 rounded-full border border-border/60 bg-background/80 px-2.5 py-1 text-xs text-muted-foreground backdrop-blur-sm"
        data-character={pose.character}
        data-bot-stage-status
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full bg-muted-foreground/50",
            (pose.character === "thinking" || micLive || speaking) && "bg-primary",
            pose.character === "error" && "bg-destructive",
          )}
        />
        <span className="font-medium text-foreground">{bot.name}</span>
        <span aria-hidden>·</span>
        <span>{status}</span>
      </p>
      <div ref={avatarRef} className="relative min-h-0 w-full max-w-xl flex-1 pt-4">
        <BotAvatar
          bot={bot}
          pose={pose}
          size="stage"
          mouth={playback?.mouth ?? null}
          gaze={character ? caretGaze : null}
        />
      </div>
      {heard === null && line === null ? null : (
        <div className="flex max-w-xl flex-col items-center gap-1 px-6 pt-1 text-center">
          {heard === null ? null : (
            <p className="text-xs text-muted-foreground" data-bot-stage-heard>
              {gt("You: {text}", { text: caption(heard) })}
            </p>
          )}
          {line === null ? null : (
            <p className="text-sm text-foreground/90" data-bot-stage-caption>
              {line}
            </p>
          )}
        </div>
      )}
      <div
        role="toolbar"
        aria-label={gt("{name} voice controls", { name: bot.name })}
        className={cn(
          "flex items-center gap-0.5 rounded-full border border-border/60 bg-background/80 p-1 shadow-xs backdrop-blur-sm transition-opacity duration-200 motion-reduce:transition-none",
          character ? "mt-2 mb-3" : "mt-3",
          micLive
            ? "opacity-100"
            : "opacity-0 group-hover/stage:opacity-100 group-focus-within/stage:opacity-100",
        )}
        data-bot-stage-controls
      >
        {/* Quiet icon controls: they fade in on hover or keyboard focus and stay while the mic is live. */}
        <Button
          variant={mic === "recording" ? "secondary" : "ghost-muted"}
          size="icon-sm"
          aria-pressed={mic === "recording"}
          aria-label={
            mic === "recording" && !handsFree ? gt("Release to send") : gt("Hold to talk")
          }
          title={gt("Hold to talk")}
          data-bot-push-to-talk
          onPointerDown={(event) => {
            event.preventDefault();
            unlockAudio();
            playback?.stop();
            void inputRef.current?.begin();
          }}
          onPointerUp={() => inputRef.current?.end()}
          onPointerLeave={() => inputRef.current?.end()}
        >
          <Mic />
        </Button>
        <Button
          variant={handsFree ? "secondary" : "ghost-muted"}
          size="icon-sm"
          aria-pressed={handsFree}
          aria-label={gt("Hands-free")}
          title={gt("Hands-free")}
          data-bot-hands-free
          onClick={() => void toggleHandsFree()}
        >
          <AudioLines />
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-pressed={speakReplies}
          aria-label={
            speakReplies
              ? gt("Mute {name}", { name: bot.name })
              : gt("Unmute {name}", { name: bot.name })
          }
          title={
            speakReplies
              ? gt("Mute {name}", { name: bot.name })
              : gt("Unmute {name}", { name: bot.name })
          }
          onClick={() => {
            unlockAudio();
            setSpeakReplies(!speakReplies);
          }}
        >
          {speakReplies ? <Volume2 /> : <VolumeX />}
        </Button>
        <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
        {character ? (
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-pressed={props.chatShown === true}
            aria-label={props.chatShown === true ? gt("Hide chat") : gt("Show chat")}
            title={props.chatShown === true ? gt("Hide chat") : gt("Show chat")}
            data-bot-stage-chat-toggle
            onClick={() => setCharacterChat(props.chatShown !== true)}
          >
            {props.chatShown === true ? <PanelRightClose /> : <PanelRightOpen />}
          </Button>
        ) : (
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt("Show chat")}
            title={gt("Show chat")}
            onClick={() => setVoiceMode(false)}
          >
            <MessageSquareText />
          </Button>
        )}
      </div>
    </section>
  );
}
