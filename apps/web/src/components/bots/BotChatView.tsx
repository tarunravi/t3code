import type { OrchestrationV2ThreadShell, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, LoaderCircleIcon, WrenchIcon, XIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";

import { observeResize } from "~/lib/observeResize";
import { useQuietBotThreadShells, useThreadVisibleTurnItems } from "~/state/entities";
import { cn } from "~/lib/utils";
import type { PendingApproval } from "~/session-logic";

import ChatMarkdown from "../ChatMarkdown";
import { PendingApprovalRow } from "../chat/TimelinePendingApprovalRow";
import type { TimelineRowSharedState } from "../chat/timelineRowContext";
import { BotMascot } from "./BotMascot.tsx";
import { BotSettingsForm } from "./BotSettingsForm.tsx";
import {
  BotSideConversation,
  botForExchange,
  faceOf,
  InboundMessage,
  MessagedLine,
  sideMessagesFromExchanges,
  type BotFace,
  type SideMessage,
} from "./BotExchangeView.tsx";
import {
  buildBotChatEntries,
  helperNames,
  sameBot,
  type BotChatEntry,
  type BotChatHelper,
  type BotChatStepState,
  type BotChatTool,
  workedSeconds,
} from "./botChat.logic.ts";
import { activityOf } from "./botPose.ts";
import { botForThread, useBotRegistry, type BotCard } from "./botRegistry.ts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useBotView } from "./botViewStore.ts";
import { activityIsLive } from "@t3tools/bots/avatar";

/** Closer than this to the end, a new message keeps the chat pinned to the bottom. */
const FOLLOW_SLACK_PX = 120;

/**
 * The bot whose chat view this thread shows, or null for a normal thread.
 * Voice mode shows the voice stage instead.
 */
export function useBotChat(thread: OrchestrationV2ThreadShell | null): BotCard | null {
  const bots = useBotRegistry();
  const { voiceMode } = useBotView();
  if (thread === null || voiceMode) return null;
  return botForThread(bots, thread.id, thread.managedByBotId);
}

/**
 * The chat header: the bot's mascot and name in a pill centred over the view,
 * with a quiet note while it works. Clicking it opens that bot's settings, with a
 * way through to Settings → Bots.
 */
export function BotChatHeader(props: {
  readonly bot: BotCard;
  readonly thread: OrchestrationV2ThreadShell;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const working = activityIsLive(activityOf(props.thread));
  const { bot } = props;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="glass"
            size="sm-pill"
            className="absolute top-1/2 left-1/2 z-10 max-w-[min(20rem,50%)] -translate-x-1/2 -translate-y-1/2 [-webkit-app-region:no-drag]"
          />
        }
        aria-label={gt("{name} settings", { name: bot.name })}
        data-bot-chat-header
      >
        <BotMascot shape={bot.shape} color={bot.color} size={22} working={working} />
        <span className="truncate text-sm font-medium text-foreground">{bot.name}</span>
        {working ? (
          <span className="shrink-0 text-xs text-muted-foreground" data-bot-chat-header-status>
            {gt("working…")}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="center"
        padding="none"
        className="w-[min(24rem,calc(100vw-2rem))]"
        data-bot-header-settings
      >
        {/* Solid, not the menu glass: the form sits over the character, which smeared through it. */}
        <div className="bg-popover">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <BotMascot shape={bot.shape} color={bot.color} size={20} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{bot.name}</span>
            <Button
              variant="ghost"
              size="compact"
              data-bot-header-all-settings
              onClick={() => {
                setOpen(false);
                void navigate({ to: "/settings/bots", search: { bot: bot.handle } });
              }}
            >
              {gt("All bot settings")}
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
          <div className="max-h-[min(32rem,70vh)] overflow-y-auto">
            <BotSettingsForm bot={bot} onDone={() => setOpen(false)} />
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function StepIcon(props: { readonly state: BotChatStepState }) {
  if (props.state === "running") {
    return <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin text-info" />;
  }
  if (props.state === "failed") {
    return <XIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />;
  }
  return <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />;
}

function useToolLabel() {
  const gt = useGT();
  return (tool: BotChatTool) => {
    switch (tool.kind) {
      case "shell":
        return gt("Shell");
      case "edit":
        return gt("Edit");
      case "search":
        return gt("Search");
      case "web":
        return gt("Web");
      case "tool":
        return tool.name ?? gt("Tool");
    }
  };
}

function ToolLine(props: { readonly tool: BotChatTool }) {
  const gt = useGT();
  const label = useToolLabel()(props.tool);
  const [open, setOpen] = useState(false);
  const { tool } = props;
  const countText =
    tool.count === null
      ? null
      : tool.kind === "search"
        ? gt("{count, plural, one {# match} other {# matches}}", { count: tool.count })
        : gt("{count, plural, one {# result} other {# results}}", { count: tool.count });
  const result = [tool.result, countText]
    .filter((part) => part !== null && part !== "")
    .join(" · ");
  const line = (
    <>
      <StepIcon state={tool.state} />
      <span className="shrink-0 font-medium text-foreground">{label}</span>
      {result === "" ? null : (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground">
            →
          </span>
          <span className="min-w-0 truncate text-muted-foreground">{result}</span>
        </>
      )}
    </>
  );
  if (tool.detail === null) {
    return (
      <li className="flex min-w-0 items-center gap-1.5 px-1 py-0.5" data-bot-chat-tool={tool.kind}>
        {line}
      </li>
    );
  }
  return (
    <li className="min-w-0" data-bot-chat-tool={tool.kind}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => setOpen(!open)}
      >
        {line}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "ms-auto size-3 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? (
        <pre className="mx-1 mt-1 mb-1.5 max-h-64 overflow-auto rounded-md bg-background/70 p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {tool.detail}
        </pre>
      ) : null}
    </li>
  );
}

/**
 * A run of tool calls as one quiet status line that opens to the steps.
 */
function ToolsBlock(props: { readonly entry: Extract<BotChatEntry, { kind: "tools" }> }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { tools } = props.entry;
  const running = tools.some((tool) => tool.state === "running");
  const failed = tools.some((tool) => tool.state === "failed");
  const seconds = workedSeconds(props.entry);
  const summary = running
    ? gt("Working…")
    : seconds === null
      ? gt("Worked")
      : gt("Worked for {seconds}s", { seconds });
  return (
    <div className="flex w-full min-w-0 flex-col items-start" data-bot-chat-tools>
      <button
        type="button"
        aria-expanded={open}
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => setOpen(!open)}
      >
        {running ? (
          <StepIcon state="running" />
        ) : failed ? (
          <StepIcon state="failed" />
        ) : (
          <WrenchIcon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate">{summary}</span>
        <span aria-hidden className="shrink-0">
          ·
        </span>
        <span className="shrink-0 tabular-nums">
          {gt("{count, plural, one {# step} other {# steps}}", { count: tools.length })}
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
        />
      </button>
      {open ? (
        <ul
          aria-label={gt("Tool activity")}
          className="ms-3 mt-1 flex w-fit max-w-full min-w-0 flex-col border-s border-border ps-2 text-xs"
        >
          {tools.map((tool) => (
            <ToolLine key={tool.id} tool={tool} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function HelpersBlock(props: {
  readonly helpers: readonly BotChatHelper[];
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const fallback = gt("Helper");
  const names = helperNames(props.helpers, fallback);
  const lead = names.slice(0, -1).join(", ");
  const label =
    names.length === 1
      ? gt("Messages from {name}", { name: names[0]! })
      : gt("Messages from {names} and {last}", { names: lead, last: names.at(-1)! });
  const running = props.helpers.some((helper) => helper.state === "running");
  return (
    <div className="flex flex-col items-start gap-2" data-bot-chat-helpers>
      <button
        type="button"
        aria-expanded={open}
        className="flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => setOpen(!open)}
      >
        {running ? <StepIcon state="running" /> : null}
        <span className="truncate">{label}</span>
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
        />
      </button>
      {open ? (
        <div className="flex w-full flex-col gap-2">
          {props.helpers.map((helper) => (
            <div
              key={helper.id}
              className="w-fit max-w-[85%] rounded-2xl rounded-bl-md bg-message px-3.5 py-2 text-sm text-message-foreground"
              data-bot-chat-helper
            >
              <p className="flex items-center gap-1.5 pb-0.5 text-xs font-medium text-info">
                <StepIcon state={helper.state} />
                {helper.name ?? fallback}
              </p>
              {helper.text === null ? (
                <p className="text-xs text-muted-foreground">{gt("Working…")}</p>
              ) : (
                <ChatMarkdown text={helper.text} cwd={props.cwd} />
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Row(props: { readonly side: "start" | "end" | "center"; readonly children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0",
        props.side === "end" && "justify-end",
        props.side === "center" && "justify-center",
      )}
    >
      {props.children}
    </div>
  );
}

function UserBubble(props: { readonly text: string }) {
  return (
    <Row side="end">
      <div
        className="max-w-[80%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap text-primary-foreground"
        data-bot-chat-user
      >
        {props.text}
      </div>
    </Row>
  );
}

/** Which side conversation covers the chat: one this bot started, or one another bot started. */
type SideView =
  | { readonly kind: "sent"; readonly exchangeId: string }
  | { readonly kind: "received"; readonly senderBotId: string };

function EntryView(props: {
  readonly entry: BotChatEntry;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly bots: readonly BotCard[];
  readonly senderOf: (threadId: string) => BotCard | null;
  readonly onOpenSide: (view: SideView) => void;
}) {
  const { entry } = props;
  switch (entry.kind) {
    case "user":
      return <UserBubble text={entry.text} />;
    case "inbound": {
      const sender = props.senderOf(entry.senderThreadId);
      // A thread that is no bot's, such as a helper's, keeps the plain bubble.
      if (sender === null) return <UserBubble text={entry.text} />;
      return (
        <InboundMessage
          sender={sender}
          text={entry.text}
          cwd={props.cwd}
          onOpen={() => props.onOpenSide({ kind: "received", senderBotId: sender.id })}
        />
      );
    }
    case "messaged": {
      const target = faceOf(
        botForExchange(props.bots, entry.exchange),
        entry.exchange.targetName ?? entry.exchange.target,
      );
      return (
        <MessagedLine
          exchange={entry.exchange}
          target={target}
          onOpen={() => props.onOpenSide({ kind: "sent", exchangeId: entry.exchange.id })}
        />
      );
    }
    case "bot":
      return (
        <Row side="start">
          <div
            className="max-w-[85%] min-w-0 rounded-2xl rounded-bl-md bg-message px-3.5 py-2 text-sm text-message-foreground [&_pre]:max-w-full"
            data-bot-chat-reply
          >
            <ChatMarkdown
              text={entry.text}
              cwd={props.cwd}
              threadRef={props.threadRef ?? undefined}
              isStreaming={entry.streaming}
              streamingId={entry.itemId}
            />
          </div>
        </Row>
      );
    case "tools":
      return (
        <Row side="start">
          <ToolsBlock entry={entry} />
        </Row>
      );
    case "helpers":
      return <HelpersBlock helpers={entry.helpers} cwd={props.cwd} />;
    case "notice":
      return (
        <Row side="center">
          <p
            className={cn(
              "max-w-[85%] text-center text-xs",
              entry.tone === "error" ? "text-destructive" : "text-muted-foreground",
            )}
            data-bot-chat-notice
          >
            {entry.text}
          </p>
        </Row>
      );
  }
}

/** The bot whose thread sent a message: its main thread, or any thread tagged with it. */
function senderLookup(
  bots: readonly BotCard[],
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "source">>,
) {
  return (threadId: string): BotCard | null => {
    const byMain = bots.find((bot) => bot.threadId === threadId);
    if (byMain !== undefined) return byMain;
    const botId = shells.find((shell) => shell.source.id === threadId)?.source.managedByBotId;
    return botId === undefined ? null : (bots.find((bot) => bot.id === botId) ?? null);
  };
}

/**
 * The side conversation's two bots and messages. Sent: every exchange with that
 * bot from this chat. Received: each message from that bot and this bot's reply.
 */
function sideConversation(input: {
  readonly view: SideView;
  readonly bot: BotCard;
  readonly bots: readonly BotCard[];
  readonly entries: readonly BotChatEntry[];
  readonly senderOf: (threadId: string) => BotCard | null;
  readonly working: boolean;
}): { first: BotFace; second: BotFace; messages: SideMessage[] } | null {
  const { view, entries } = input;
  if (view.kind === "sent") {
    const exchanges = entries.flatMap((entry) =>
      entry.kind === "messaged" ? [entry.exchange] : [],
    );
    const anchor = exchanges.find((exchange) => exchange.id === view.exchangeId);
    if (anchor === undefined) return null;
    return {
      first: input.bot,
      second: faceOf(botForExchange(input.bots, anchor), anchor.targetName ?? anchor.target),
      messages: sideMessagesFromExchanges(exchanges.filter((other) => sameBot(anchor, other))),
    };
  }
  const sender = input.bots.find((bot) => bot.id === view.senderBotId);
  if (sender === undefined) return null;
  const messages: SideMessage[] = [];
  let awaiting: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "inbound" && input.senderOf(entry.senderThreadId)?.id === sender.id) {
      messages.push({ id: entry.id, from: "first", text: entry.text, note: null, state: "done" });
      awaiting = entry.id;
    } else if (entry.kind === "bot" && awaiting !== null) {
      messages.push({
        id: entry.id,
        from: "second",
        text: entry.text,
        note: null,
        state: entry.streaming ? "running" : "done",
      });
      awaiting = null;
    } else if (entry.kind === "user" || entry.kind === "inbound") {
      awaiting = null;
    }
  }
  if (awaiting !== null && input.working) {
    messages.push({
      id: `${awaiting}:reply`,
      from: "second",
      text: null,
      note: null,
      state: "running",
    });
  }
  return { first: sender, second: input.bot, messages };
}

/**
 * A bot's conversation as a messenger-style chat: the user's messages on the
 * right, the bot's replies on the left, tool calls folded into one-line results
 * and helpers credited inline. It reads the same thread data as the normal
 * timeline; only the presentation differs.
 */
export function BotChatTimeline(
  props: {
    readonly bot: BotCard;
    readonly thread: OrchestrationV2ThreadShell;
    readonly threadRef: ScopedThreadRef | null;
    readonly cwd: string | undefined;
    /** Space the composer overlay covers at the bottom. */
    readonly bottomInset: number;
    readonly pendingApprovals: ReadonlyArray<PendingApproval>;
    readonly heldApprovalRequestIds: ReadonlySet<string>;
  } & Pick<
    TimelineRowSharedState,
    "respondingRequestIds" | "canOperateThread" | "onRespondToApproval"
  >,
) {
  const gt = useGT();
  const items = useThreadVisibleTurnItems(props.threadRef);
  const entries = buildBotChatEntries(items);
  const working = activityIsLive(activityOf(props.thread));
  const bots = useBotRegistry();
  const botShells = useQuietBotThreadShells();
  const senderOf = senderLookup(bots, botShells);
  const [sideView, setSideView] = useState<SideView | null>(null);
  const side =
    sideView === null
      ? null
      : sideConversation({ view: sideView, bot: props.bot, bots, entries, senderOf, working });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const last = entries.at(-1);
  // New messages and streamed text grow the content; while the reader is at the
  // bottom, each growth keeps the newest line in view.
  const followContent = (content: HTMLDivElement | null) => {
    if (content === null) return;
    return observeResize(content, () => {
      const element = scrollRef.current;
      if (element !== null && followRef.current) element.scrollTop = element.scrollHeight;
    });
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        role="region"
        className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both"
        aria-label={gt("Conversation with {name}", { name: props.bot.name })}
        data-bot-chat
        onScroll={(event) => {
          const element = event.currentTarget;
          followRef.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_SLACK_PX;
        }}
      >
        <div
          ref={followContent}
          className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-3 px-4 pt-4"
          style={{ paddingBottom: props.bottomInset + 16 }}
        >
          {entries.length === 0 ? (
            <div className="flex flex-col items-center gap-2 pt-16 text-center">
              <BotMascot shape={props.bot.shape} color={props.bot.color} size={56} />
              <p className="text-sm text-muted-foreground">
                {gt("Say hi to {name}.", { name: props.bot.name })}
              </p>
            </div>
          ) : (
            entries.map((entry) => (
              <EntryView
                key={entry.id}
                entry={entry}
                cwd={props.cwd}
                threadRef={props.threadRef}
                bots={bots}
                senderOf={senderOf}
                onOpenSide={setSideView}
              />
            ))
          )}
          {props.pendingApprovals
            .filter((approval) => !props.heldApprovalRequestIds.has(approval.requestId))
            .map((approval) => (
              <PendingApprovalRow
                key={approval.requestId}
                approval={approval}
                respondingRequestIds={props.respondingRequestIds}
                canOperateThread={props.canOperateThread}
                onRespondToApproval={props.onRespondToApproval}
              />
            ))}
          {working && last?.kind !== "bot" ? (
            <Row side="start">
              <span
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                data-bot-chat-typing
              >
                <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
                {gt("{name} is working…", { name: props.bot.name })}
              </span>
            </Row>
          ) : null}
        </div>
      </div>
      {side === null ? null : (
        <BotSideConversation
          first={side.first}
          second={side.second}
          messages={side.messages}
          cwd={props.cwd}
          bottomInset={props.bottomInset}
          onClose={() => setSideView(null)}
        />
      )}
      {/* The composer floats over the chat; the fade keeps messages from showing around it. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-background from-60% to-transparent"
        style={{ height: props.bottomInset }}
      />
    </div>
  );
}
