import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  botExchange,
  botForExchange,
  type BotChatStepState,
  type BotExchange,
} from "@t3tools/client-runtime/state/bot-chat";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { useGT } from "gt-react-native";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import {
  Pressable,
  View,
  type ColorValue,
  type DimensionValue,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { ThreadFeedActivity } from "../../lib/threadActivity";
import { useQuietThreadShell } from "../../state/entities";
import { copyPromptLink } from "../prompt-links/prompt-link-actions";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useBotChatScope } from "./botChatScope";
import { BotMascot, type BotMascotLook } from "./BotMascot";
import { botForThread, botNameColor } from "./botPresentation";

/** A bot as the exchange rows show it; a bot the roster no longer lists keeps the name it was given. */
export interface BotFace extends BotMascotLook {
  readonly name: string;
}

export function faceOf(
  bot: EnvironmentBotSummary | null | undefined,
  fallbackName: string,
): BotFace {
  return bot ?? { name: fallbackName, handle: fallbackName, shape: "hex", color: "gray" };
}

export function exchangeFace(
  bots: ReadonlyArray<EnvironmentBotSummary>,
  exchange: BotExchange,
  fallbackName: string,
): BotFace {
  return faceOf(
    botForExchange(bots, exchange),
    exchange.targetName?.trim() || exchange.target.replace(/^@+/u, "").trim() || fallbackName,
  );
}

export function BotName(props: {
  readonly bot: BotFace;
  readonly className?: string;
  readonly textRole?: "caption" | "label" | "footnote" | "body";
}) {
  const theme = useUniwindTheme();
  const color = botNameColor(props.bot, [theme["--color-screen"], theme["--color-sheet-solid"]]);
  return (
    <AppText
      className={cn("shrink font-t3-medium", color === null && "text-foreground", props.className)}
      numberOfLines={1}
      textRole={props.textRole ?? "label"}
      style={color === null ? undefined : { color }}
    >
      {props.bot.name}
    </AppText>
  );
}

export interface CompactBubbleAction {
  readonly id: string;
  readonly title: string;
  readonly image?: string;
}

/**
 * The actions a compact bubble keeps out of the layout: a long press opens them as a menu, and
 * VoiceOver reaches the same set through the bubble's accessibility actions.
 */
export function CompactBubbleMenu(props: {
  readonly actions: ReadonlyArray<CompactBubbleAction>;
  readonly accessibilityLabel: string;
  readonly accessibilityHint: string;
  readonly onAction: (id: string) => void;
  readonly children: ReactElement<PressableProps>;
}) {
  return (
    <Menu
      actions={[...props.actions]}
      onPressAction={({ nativeEvent }) => props.onAction(nativeEvent.event)}
      shouldOpenOnLongPress
    >
      {cloneElement(props.children, {
        accessible: true,
        accessibilityRole: "button",
        accessibilityLabel: props.accessibilityLabel,
        accessibilityHint: props.accessibilityHint,
        accessibilityActions: props.actions.map((action) => ({
          name: action.id,
          label: action.title,
        })),
        onAccessibilityAction: (event) => props.onAction(event.nativeEvent.actionName),
      })}
    </Menu>
  );
}

/**
 * The menu a user-role message bubble gets in the compact chat: Copy message, plus Copy prompt
 * link while the text fits one. Renders the bubble itself — `enabled` false, a plain View.
 */
export function UserBubbleMenu(props: {
  readonly enabled: boolean;
  readonly text: string;
  readonly contextCopy?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  if (!props.enabled) {
    return (
      <View className={props.className} style={props.style}>
        {props.children}
      </View>
    );
  }
  const linkText = replaceComposerContextReferences(props.text, (reference) => reference.label);
  const actions: CompactBubbleAction[] = [
    { id: "copy-message", title: gt("Copy message"), image: "doc.on.doc" },
    ...(linkText.length <= PROMPT_LINK_MAX_PROMPT_LENGTH
      ? [{ id: "copy-prompt-link", title: gt("Copy prompt link"), image: "link" }]
      : []),
  ];
  return (
    <CompactBubbleMenu
      actions={actions}
      accessibilityLabel={props.text}
      accessibilityHint={gt("Long press for message actions")}
      onAction={(id) => {
        if (id === "copy-message") {
          if (props.contextCopy === undefined) copyTextWithHaptic(props.text);
          else props.contextCopy();
        } else if (id === "copy-prompt-link") {
          void copyPromptLink(linkText);
        }
      }}
    >
      <Pressable className={props.className} style={props.style}>
        {props.children}
      </Pressable>
    </CompactBubbleMenu>
  );
}

function StepGlyph(props: { readonly state: BotChatStepState }) {
  if (props.state === "failed") {
    return (
      <SymbolView
        name="exclamationmark.circle"
        size={13}
        tintColorClassName="accent-danger-foreground"
      />
    );
  }
  return null;
}

/**
 * "Messaged ● Kai" or "Message from ● Grok": a centred, tappable line that credits the other bot
 * and opens the two bots' conversation.
 */
function BotCreditLine(props: {
  readonly lead: string;
  readonly bot: BotFace;
  readonly state: BotChatStepState;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <View className="items-center">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={gt("Opens the conversation between the two bots.")}
        className="min-h-[44px] max-w-full min-w-[44px] flex-row items-center gap-1.5 rounded-full px-3 py-1.5 active:bg-subtle"
        onPress={props.onPress}
      >
        <StepGlyph state={props.state} />
        <AppText className="text-foreground-muted" textRole="label">
          {props.lead}
        </AppText>
        <BotMascot bot={props.bot} size={20} />
        <BotName bot={props.bot} />
        <SymbolView name="chevron.right" size={10} tintColorClassName="accent-icon-subtle" />
      </Pressable>
    </View>
  );
}

function BotMessagedLine(props: {
  readonly exchange: BotExchange;
  readonly bots: ReadonlyArray<EnvironmentBotSummary>;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { exchange } = props;
  const target = exchangeFace(props.bots, exchange, gt("Bot"));
  const status =
    exchange.state === "running"
      ? gt("Waiting for a reply")
      : exchange.state === "failed"
        ? gt("No reply")
        : gt("Replied", { $context: "bot message status" });
  return (
    <BotCreditLine
      lead={gt("Messaged", { $context: "a bot sent another bot a message" })}
      bot={target}
      state={exchange.state}
      accessibilityLabel={gt("Messaged {name}. {status}.", { name: target.name, status })}
      onPress={props.onOpen}
    />
  );
}

/** Each `message_bot` call in a feed group as a "Messaged …" line. */
export function BotMessagedLines(props: {
  readonly activities: ReadonlyArray<ThreadFeedActivity>;
}) {
  const scope = useBotChatScope();
  const exchanges = props.activities.flatMap((activity) => {
    const exchange = botExchange(activity.projectedItem.item);
    return exchange === null ? [] : [exchange];
  });
  return (
    <View className="mb-2 gap-0.5">
      {exchanges.map((exchange) => (
        <BotMessagedLine
          key={exchange.id}
          exchange={exchange}
          bots={scope?.bots ?? []}
          onOpen={() => scope?.openSide({ kind: "sent", exchangeId: exchange.id })}
        />
      ))}
    </View>
  );
}

/** The bot whose thread sent a message: its main thread, or a chat it manages, never a helper's. */
function useSenderBot(
  environmentId: EnvironmentId,
  senderThreadId: ThreadId | undefined,
  bots: ReadonlyArray<EnvironmentBotSummary>,
): EnvironmentBotSummary | null {
  const shell = useQuietThreadShell(
    senderThreadId === undefined ? null : scopeThreadRef(environmentId, senderThreadId),
  );
  if (senderThreadId === undefined) return null;
  if (shell !== null) return botForThread(bots, shell) ?? null;
  return bots.find((bot) => bot.threadId === senderThreadId) ?? null;
}

/**
 * A message another bot sent this one: credited to that bot on the bot side of the chat, never
 * in the user's bubble. A sender that is no bot keeps the feed's normal presentation.
 */
export function BotInboundMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly senderThreadId: ThreadId | undefined;
  readonly fallback: ReactNode;
  readonly bubbleColor: ColorValue;
  readonly bubbleMaxWidth: DimensionValue;
  readonly fullWidth: boolean;
  readonly menuText: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const scope = useBotChatScope();
  const sender = useSenderBot(props.environmentId, props.senderThreadId, scope?.bots ?? []);
  if (scope === null || sender === null || sender.id === scope.bot?.id) return props.fallback;
  return (
    <View className="mb-2 gap-1">
      <BotCreditLine
        lead={gt("Message from", { $context: "a message another bot sent" })}
        bot={sender}
        state="done"
        accessibilityLabel={gt("Message from {name}", { name: sender.name })}
        onPress={() => scope.openSide({ kind: "received", senderBotId: sender.id })}
      />
      <View className="items-start">
        <UserBubbleMenu
          enabled={props.menuText.trim().length > 0}
          text={props.menuText}
          className="min-w-0 gap-2 rounded-[20px] px-3.5 py-2.5"
          style={{
            backgroundColor: props.bubbleColor,
            maxWidth: props.bubbleMaxWidth,
            width: props.fullWidth ? props.bubbleMaxWidth : undefined,
          }}
        >
          {props.children}
        </UserBubbleMenu>
      </View>
    </View>
  );
}

export function BotWorkingMascot() {
  const gt = useGT();
  const scope = useBotChatScope();
  return <BotMascot bot={faceOf(scope?.bot, gt("This bot"))} size={24} working />;
}

export function BotThinkingRow(props: { readonly label?: string; readonly minHeight: number }) {
  const gt = useGT();
  const label = props.label ?? gt("Thinking");
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={label}
      className="flex-row items-center gap-2 px-1"
      style={{ minHeight: props.minHeight }}
    >
      <BotWorkingMascot />
      <AppText className="shrink text-foreground-muted" numberOfLines={1} textRole="footnote">
        {label}
      </AppText>
    </View>
  );
}
