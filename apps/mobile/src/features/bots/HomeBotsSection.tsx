import { useAtomRefresh } from "@effect/atom-react";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { indexBotActivity, type ActiveBotHelper } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { botListAtom, createBotThread } from "../../state/bots";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { BotMascot } from "./BotMascot";
import { botRowIndicator, botRowTimestamp, botThreadPreview } from "./botPresentation";

type ScopedBot = EnvironmentBotSummary & { readonly environmentId: EnvironmentId };

const VISIBLE_HELPER_LIMIT = 2;
const ROW_MASCOT_SIZE = 52;

/** A Home section title, shared by the Bots and Threads sections so they line up. */
export function HomeSectionHeader(props: { readonly title: string }) {
  return (
    <AppText
      accessibilityRole="header"
      className="px-3 py-1.5 font-semibold text-foreground-muted"
      textRole="label"
    >
      {props.title}
    </AppText>
  );
}

function BotRow(props: {
  readonly bot: ScopedBot;
  readonly environmentLabel: string | undefined;
  readonly connected: boolean;
  readonly selected: boolean;
  readonly working: boolean;
  readonly helperCountLabel: string | null;
  readonly preview: string | null;
  readonly timestamp: string | null;
  readonly indicator: "attention" | "unread" | null;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const selectDetail = useSelectWorkspaceDetail();
  const { bot } = props;
  const { environmentId } = bot;
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createThread = useAtomCommand(createBotThread, { reportFailure: false });
  const refreshBots = useAtomRefresh(botListAtom(environmentId));
  const creating = useRef(false);
  const [pending, setPending] = useState(false);
  const openThread = (threadId: NonNullable<ScopedBot["threadId"]>) =>
    selectDetail({ name: "Thread", params: { environmentId, threadId } });
  // A bot without a chat yet gets one on its first tap, so the row is the only control.
  const startChat = async () => {
    if (creating.current) return;
    creating.current = true;
    setPending(true);
    const result = await createThread({ environmentId, input: { handle: bot.handle } }).finally(
      () => {
        creating.current = false;
        setPending(false);
      },
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(gt("Could not start a chat with {name}", { name: bot.name }));
      }
      return;
    }
    refreshBots();
    openThread(result.value.threadId);
  };
  const disabled = pending || (bot.threadId === null && !(canCreate && props.connected));
  const subtitle =
    props.preview ??
    (bot.threadId === null && !disabled ? gt("Tap to start a chat") : gt("No messages yet"));
  const time = props.timestamp === null ? null : formatTime(props.timestamp);
  const status =
    props.indicator === "attention"
      ? gt("Needs attention")
      : props.indicator === "unread"
        ? gt("Unread")
        : props.working
          ? gt("Working", { $context: "thread status" })
          : null;
  const label = [
    bot.main ? gt("{name}, main bot", { name: bot.name }) : bot.name,
    props.environmentLabel,
    status,
    props.helperCountLabel,
    time,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityValue={{ text: subtitle }}
      accessibilityState={{ selected: props.selected, disabled, busy: pending }}
      className={cn(
        "min-h-[72px] flex-row items-center gap-3 rounded-2xl px-2 py-2 active:bg-subtle",
        props.selected && "bg-subtle",
      )}
      disabled={disabled}
      onPress={() => {
        if (bot.threadId !== null) openThread(bot.threadId);
        else void startChat();
      }}
    >
      <BotMascot bot={bot} working={props.working} size={ROW_MASCOT_SIZE} />
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <AppText className="shrink font-t3-medium" numberOfLines={1} textRole="headline">
              {bot.name}
            </AppText>
            {bot.main ? (
              <SymbolView name="star.fill" size={10} tintColorClassName="accent-icon-subtle" />
            ) : null}
            {props.environmentLabel ? (
              <AppText
                className="shrink text-foreground-tertiary"
                numberOfLines={1}
                textRole="label"
              >
                {props.environmentLabel}
              </AppText>
            ) : null}
          </View>
          {time === null ? null : (
            <AppText className="tabular-nums text-foreground-tertiary" textRole="label">
              {time}
            </AppText>
          )}
        </View>
        <View className="min-h-5 flex-row items-center gap-3">
          <AppText className="flex-1 text-foreground-muted" numberOfLines={1} textRole="footnote">
            {subtitle}
          </AppText>
          {pending ? (
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          ) : props.indicator !== null ? (
            <View
              className={cn(
                "size-2.5 rounded-full",
                props.indicator === "attention" ? "bg-warning-foreground" : "bg-primary",
              )}
            />
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function BotHelperRow(props: { readonly helper: ActiveBotHelper; readonly selected: boolean }) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { helper } = props;
  const ref = helper.threadRef;
  const title = helper.title ?? gt("Helper");
  const status = helper.needsAttention
    ? gt("Needs attention")
    : gt("Working", { $context: "thread status" });
  const label = gt("{title}. {status}.", { title, status });
  const className = "min-h-[44px] flex-row items-center gap-2 rounded-lg px-2 android:min-h-[48px]";
  const content = (
    <>
      <View
        className={cn(
          "size-1.5 rounded-full",
          helper.needsAttention ? "bg-warning-foreground" : "bg-foreground-tertiary",
        )}
      />
      <AppText className="flex-1" numberOfLines={1} textRole="footnote">
        {title}
      </AppText>
    </>
  );
  return ref === null ? (
    <View accessible accessibilityLabel={label} className={className}>
      {content}
    </View>
  ) : (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      className={cn(className, "active:bg-subtle", props.selected && "bg-subtle")}
      onPress={() => selectDetail({ name: "Thread", params: ref })}
    >
      {content}
    </Pressable>
  );
}

export function HomeBotsSection(props: {
  readonly bots: ReadonlyArray<ScopedBot>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connectionState: string;
  }>;
  readonly selectedThreadKey: string | null;
}) {
  const gt = useGT();
  const threads = useQuietThreadShells();
  const activity = useMemo(() => indexBotActivity(threads), [threads]);
  const environmentById = new Map(props.environments.map((env) => [env.environmentId, env]));
  return (
    <View className="gap-0.5 px-3 pt-1 pb-4">
      <HomeSectionHeader title={gt("Bots")} />
      {props.bots.map((bot) => {
        const environment = environmentById.get(bot.environmentId);
        const threadKey =
          bot.threadId === null ? null : scopedThreadKey(bot.environmentId, bot.threadId);
        const primaryThread =
          bot.threadId === null ? undefined : activity.thread(bot.environmentId, bot.threadId);
        const { working, helpers } = activity.forBot(bot.environmentId, bot.id, bot.threadId);
        const latestMessage = primaryThread?.source.latestVisibleMessage;
        const helperCountLabel =
          helpers.length === 0
            ? null
            : gt("{count, plural, one {{count} active helper} other {{count} active helpers}}", {
                count: helpers.length,
              });
        return (
          <View key={JSON.stringify([bot.environmentId, bot.id])}>
            <BotRow
              bot={bot}
              selected={threadKey !== null && threadKey === props.selectedThreadKey}
              environmentLabel={props.environments.length > 1 ? environment?.label : undefined}
              connected={environment?.connectionState === "connected"}
              working={working}
              helperCountLabel={helperCountLabel}
              preview={botThreadPreview(latestMessage)}
              timestamp={botRowTimestamp(latestMessage)}
              indicator={botRowIndicator(primaryThread)}
            />
            {helperCountLabel === null ? null : (
              <View
                className="mb-2 border-s border-input-border ps-2"
                style={{ marginStart: 8 + ROW_MASCOT_SIZE / 2 }}
              >
                <AppText className="px-2 py-1 text-foreground-muted" textRole="caption">
                  {helperCountLabel}
                </AppText>
                {helpers.slice(0, VISIBLE_HELPER_LIMIT).map((helper) => {
                  const ref = helper.threadRef;
                  return (
                    <BotHelperRow
                      key={helper.key}
                      helper={helper}
                      selected={
                        ref !== null &&
                        scopedThreadKey(ref.environmentId, ref.threadId) === props.selectedThreadKey
                      }
                    />
                  );
                })}
                {helpers.length > VISIBLE_HELPER_LIMIT ? (
                  <AppText className="px-2 py-1 text-foreground-muted" textRole="caption">
                    {gt("+{count} more", { count: helpers.length - VISIBLE_HELPER_LIMIT })}
                  </AppText>
                ) : null}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
