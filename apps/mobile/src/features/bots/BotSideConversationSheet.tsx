import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import {
  buildBotChatEntries,
  receivedSideMessages,
  sentSideConversation,
  type SideMessage,
} from "@t3tools/client-runtime/state/bot-chat";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Modal, Platform, ScrollView, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { SheetCloseButton } from "../../components/ui/SheetHeader";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { hasWideMarkdownBlock } from "../../lib/wideMarkdownBlocks";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useQuietThreadShells } from "../../state/entities";
import { useThreadVisibleTurnItems } from "../../state/use-thread-detail";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import type { BotSideView } from "./botChatScope";
import { BotName, exchangeFace, faceOf, UserBubbleMenu, type BotFace } from "./BotChatRows";
import { BotMascot } from "./BotMascot";
import { botForThread } from "./botPresentation";

interface SideConversation {
  readonly first: BotFace;
  readonly second: BotFace;
  readonly messages: ReadonlyArray<SideMessage>;
}

/**
 * The two bots and their messages for `view`, read from this chat's own items. Sent: every
 * exchange with that bot from this chat. Received: each message that bot sent and the reply.
 */
function useSideConversation(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: EnvironmentBotSummary | null;
  readonly bots: ReadonlyArray<EnvironmentBotSummary>;
  readonly view: BotSideView;
  readonly working: boolean;
}): SideConversation | null {
  const gt = useGT();
  const items = useThreadVisibleTurnItems({
    environmentId: props.environmentId,
    threadId: props.threadId,
  });
  const shells = useQuietThreadShells();
  const entries = buildBotChatEntries(items);
  const self = faceOf(props.bot, gt("This bot"));
  const { view, bots } = props;
  if (view.kind === "sent") {
    const sent = sentSideConversation(entries, view.exchangeId);
    if (sent === null) return null;
    const target = exchangeFace(bots, sent.anchor, gt("Bot"));
    return { first: self, second: target, messages: sent.messages };
  }
  const sender = bots.find((bot) => bot.id === view.senderBotId);
  if (sender === undefined) return null;
  const fromSender = (senderThreadId: string) => {
    if (sender.threadId === senderThreadId) return true;
    const shell = shells.find(
      (candidate) =>
        candidate.environmentId === props.environmentId && candidate.id === senderThreadId,
    );
    return shell !== undefined && botForThread(bots, shell)?.id === sender.id;
  };
  return {
    first: sender,
    second: self,
    messages: receivedSideMessages(entries, fromSender, props.working),
  };
}

function SideBubble(props: { readonly bot: BotFace; readonly message: SideMessage }) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const { message } = props;
  const fullWidth =
    message.text !== null &&
    hasWideMarkdownBlock(message.text, {
      includeBlockquotes: Platform.OS === "ios",
      includeOrderedLists: Platform.OS === "android",
    });
  return (
    <View className="flex-row items-end gap-2">
      <BotMascot bot={props.bot} size={28} working={message.state === "running"} />
      <View className="min-w-0 flex-1 items-start gap-1">
        <View className="ps-1">
          <BotName bot={props.bot} textRole="label" />
        </View>
        <UserBubbleMenu
          enabled={message.text !== null && message.text.trim().length > 0}
          text={message.text ?? ""}
          className="min-w-0 rounded-[20px] bg-card px-3.5 py-2.5"
          style={{ maxWidth: "92%", width: fullWidth ? "92%" : undefined }}
        >
          {message.text !== null ? (
            <SelectableMarkdownText
              markdown={message.text}
              textStyle={styles.nativeTextStyle}
              onLinkPress={(href) => void tryOpenWebLink(href, "markdown-link")}
            />
          ) : message.state === "running" ? (
            <AppText className="text-foreground-muted" textRole="footnote">
              {gt("{name} is replying…", { name: props.bot.name })}
            </AppText>
          ) : (
            <AppText className="text-foreground-muted" textRole="footnote">
              {message.note ?? gt("{name} didn't reply.", { name: props.bot.name })}
            </AppText>
          )}
        </UserBubbleMenu>
      </View>
    </View>
  );
}

/**
 * Two bots' messages to each other, read-only and apart from the user's chat: both mascots at the
 * top, every message credited to the bot that wrote it.
 */
export function BotSideConversationSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: EnvironmentBotSummary | null;
  readonly bots: ReadonlyArray<EnvironmentBotSummary>;
  readonly view: BotSideView;
  readonly working: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const conversation = useSideConversation(props);
  const title =
    conversation === null
      ? gt("Bot conversation")
      : gt("{first} and {second}", {
          first: conversation.first.name,
          second: conversation.second.name,
        });
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={props.onClose}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        {/* A Modal is its own native hierarchy, so it measures its own safe area. */}
        <SafeAreaProvider style={{ flex: 1 }}>
          <View className="flex-1 bg-screen">
            <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom", "left", "right"]}>
              <View className="flex-row items-center px-3 pt-2">
                <SheetCloseButton onClose={props.onClose} />
                <View className="flex-1" />
              </View>
              <View
                accessible
                accessibilityRole="header"
                accessibilityLabel={title}
                className="items-center gap-2 px-6 pb-4"
              >
                {conversation === null ? null : (
                  <View className="flex-row items-center">
                    <BotMascot bot={conversation.first} size={52} />
                    <View style={{ marginStart: -12 }}>
                      <BotMascot bot={conversation.second} size={52} />
                    </View>
                  </View>
                )}
                <AppText className="text-center font-t3-medium" numberOfLines={1} textRole="body">
                  {title}
                </AppText>
              </View>
              <ScrollView
                className="flex-1"
                contentContainerClassName="gap-4 px-4 pb-6"
                showsVerticalScrollIndicator={false}
              >
                {conversation === null || conversation.messages.length === 0 ? (
                  <AppText className="pt-8 text-center text-foreground-muted" textRole="footnote">
                    {gt("This conversation isn't loaded on this device.")}
                  </AppText>
                ) : (
                  conversation.messages.map((message) => (
                    <SideBubble
                      key={message.id}
                      bot={message.from === "first" ? conversation.first : conversation.second}
                      message={message}
                    />
                  ))
                )}
              </ScrollView>
              <View className="items-center px-4 pt-2 pb-3">
                <View className="flex-row items-center gap-1.5 rounded-full bg-card px-4 py-2">
                  <SymbolView
                    name={{ ios: "lock.fill", android: "lock" }}
                    size={13}
                    tintColorClassName="accent-icon-muted"
                  />
                  <AppText className="text-foreground-muted" textRole="footnote">
                    {gt("Read-only")}
                  </AppText>
                </View>
              </View>
            </SafeAreaView>
          </View>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}
