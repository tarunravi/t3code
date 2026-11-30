import { useGT } from "gt-react";
import { ArrowLeftRightIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import ChatMarkdown from "../ChatMarkdown";
import { BotMascot, botNameColor } from "./BotMascot.tsx";
import type { BotChatStepState, BotExchange } from "./botChat.logic.ts";
import type { BotCard } from "./botRegistry.ts";

/** A bot as the exchange views show it; a bot the registry no longer lists keeps its name. */
export interface BotFace {
  readonly name: string;
  readonly shape: string;
  readonly color: string;
}

export const faceOf = (card: BotCard | null, fallbackName: string): BotFace =>
  card ?? { name: fallbackName, shape: "hex", color: "gray" };

/** The bot an exchange went to: by id once the server answered, else by the name the caller used. */
export function botForExchange(bots: readonly BotCard[], exchange: BotExchange): BotCard | null {
  if (exchange.targetId !== null) {
    const byId = bots.find((bot) => bot.id === exchange.targetId);
    if (byId !== undefined) return byId;
  }
  const wanted = (exchange.targetHandle ?? exchange.target).replace(/^@+/u, "").toLowerCase();
  return (
    bots.find((bot) => bot.handle.toLowerCase() === wanted) ??
    bots.find((bot) => bot.name.toLowerCase() === wanted) ??
    null
  );
}

function BotName(props: { readonly bot: BotFace; readonly className?: string }) {
  const color = botNameColor(props.bot.color);
  return (
    <span
      className={cn(
        "truncate font-medium",
        color === undefined && "text-foreground",
        props.className,
      )}
      style={color === undefined ? undefined : { color }}
    >
      {props.bot.name}
    </span>
  );
}

/**
 * "Messaged ● Kai": a `message_bot` call in the sender's chat. It opens the
 * side conversation with that bot.
 */
export function MessagedLine(props: {
  readonly exchange: BotExchange;
  readonly target: BotFace;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { state } = props.exchange;
  return (
    <div className="flex w-full min-w-0 justify-start" data-bot-chat-messaged={state}>
      <button
        type="button"
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        aria-label={gt("Open the conversation with {name}", { name: props.target.name })}
        onClick={props.onOpen}
      >
        {state === "running" ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin text-info" />
        ) : state === "failed" ? (
          <XIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
        ) : null}
        <span className="shrink-0">{gt("Messaged")}</span>
        <BotMascot shape={props.target.shape} color={props.target.color} size={16} />
        <span className="min-w-0 truncate text-foreground">{props.target.name}</span>
      </button>
    </div>
  );
}

/** "Message from ● Lumi": a message another bot sent this one, never shown as the user's. */
export function InboundMessage(props: {
  readonly sender: BotFace;
  readonly text: string;
  readonly cwd: string | undefined;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-1" data-bot-chat-inbound>
      <button
        type="button"
        className="flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        aria-label={gt("Open the conversation with {name}", { name: props.sender.name })}
        onClick={props.onOpen}
      >
        <span className="shrink-0">{gt("Message from")}</span>
        <BotMascot shape={props.sender.shape} color={props.sender.color} size={16} />
        <BotName bot={props.sender} />
      </button>
      <div className="max-w-[85%] min-w-0 rounded-2xl rounded-tl-md border border-border bg-message px-3.5 py-2 text-sm text-message-foreground">
        <ChatMarkdown text={props.text} cwd={props.cwd} />
      </div>
    </div>
  );
}

/** One message in a side conversation: written by the first or the second bot. */
export interface SideMessage {
  readonly id: string;
  readonly from: "first" | "second";
  readonly text: string | null;
  readonly note: string | null;
  readonly state: BotChatStepState;
}

/** The sender's exchanges with one bot, as alternating messages. */
export function sideMessagesFromExchanges(exchanges: readonly BotExchange[]): SideMessage[] {
  return exchanges.flatMap((exchange) => [
    {
      id: `${exchange.id}:sent`,
      from: "first" as const,
      text: exchange.message,
      note: null,
      state: "done" as const,
    },
    {
      id: `${exchange.id}:reply`,
      from: "second" as const,
      text: exchange.reply,
      note: exchange.note,
      state: exchange.state,
    },
  ]);
}

function SideBubble(props: {
  readonly bot: BotFace;
  readonly message: SideMessage;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const { message } = props;
  let body: ReactNode;
  if (message.text !== null) {
    body = <ChatMarkdown text={message.text} cwd={props.cwd} />;
  } else if (message.state === "running") {
    body = (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        {gt("{name} is replying…", { name: props.bot.name })}
      </p>
    );
  } else {
    body = (
      <p className="text-xs text-muted-foreground">
        {message.note ?? gt("{name} didn't reply.", { name: props.bot.name })}
      </p>
    );
  }
  return (
    <div className="flex w-full min-w-0 items-end gap-2" data-bot-side-message={message.from}>
      <BotMascot shape={props.bot.shape} color={props.bot.color} size={22} className="mb-1" />
      <div className="flex max-w-[85%] min-w-0 flex-col gap-1">
        <BotName bot={props.bot} className="ps-1 text-xs" />
        <div className="min-w-0 rounded-2xl rounded-bl-md bg-message px-3.5 py-2 text-sm text-message-foreground [&_pre]:max-w-full">
          {body}
        </div>
      </div>
    </div>
  );
}

/**
 * "Lumi ⇄ Kai": two bots' messages to each other, apart from the user's chat.
 * It covers the chat until closed; Escape closes it too.
 */
export function BotSideConversation(props: {
  readonly first: BotFace;
  readonly second: BotFace;
  readonly messages: readonly SideMessage[];
  readonly cwd: string | undefined;
  readonly bottomInset: number;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { onClose } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes the overlay from anywhere in the window
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-label={gt("Conversation between {first} and {second}", {
        first: props.first.name,
        second: props.second.name,
      })}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background"
      data-bot-side-conversation
    >
      <div className="flex shrink-0 justify-center px-4 pt-3 pb-2">
        <div className="flex max-w-full min-w-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-sm shadow-xs">
          <BotMascot shape={props.first.shape} color={props.first.color} size={20} />
          <span className="truncate font-medium text-foreground">{props.first.name}</span>
          <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <BotMascot shape={props.second.shape} color={props.second.color} size={20} />
          <span className="truncate font-medium text-foreground">{props.second.name}</span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-4 pt-2 pb-4">
          {props.messages.map((message) => (
            <SideBubble
              key={message.id}
              bot={message.from === "first" ? props.first : props.second}
              message={message}
              cwd={props.cwd}
            />
          ))}
        </div>
      </div>
      <div
        className="flex shrink-0 justify-center px-4 pt-2"
        style={{ paddingBottom: props.bottomInset + 12 }}
      >
        <button
          type="button"
          className="rounded-full bg-secondary px-4 py-1.5 text-sm font-medium text-secondary-foreground hover:bg-secondary/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          onClick={onClose}
          data-bot-side-close
        >
          {gt("Close chat")}
        </button>
      </div>
    </div>
  );
}
