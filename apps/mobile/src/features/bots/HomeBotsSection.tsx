import { useAtomRefresh } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { botIsWorking } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { botListAtom, createBotThread } from "../../state/bots";
import { useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotMascot } from "./BotMascot";
import { botThreadPreview } from "./botPresentation";

type ScopedBot = EnvironmentBotSummary & { readonly environmentId: EnvironmentId };

const newChatControlClassName = "size-[44px] items-center justify-center android:size-[48px]";

function BotRow(props: {
  readonly bot: ScopedBot;
  readonly environmentLabel: string | undefined;
  readonly connected: boolean;
  readonly selected: boolean;
  readonly working: boolean;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { bot } = props;
  const { environmentId } = bot;
  const thread = useQuietThreadShell(
    bot.threadId === null ? null : scopeThreadRef(environmentId, bot.threadId),
  );
  const preview = botThreadPreview(thread?.source.latestVisibleMessage);
  const canCreate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const createThread = useAtomCommand(createBotThread, { reportFailure: false });
  const refreshBots = useAtomRefresh(botListAtom(environmentId));
  const creating = useRef(false);
  const [pending, setPending] = useState(false);
  const openThread = (threadId: NonNullable<ScopedBot["threadId"]>) =>
    selectDetail({ name: "Thread", params: { environmentId, threadId } });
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
    if (bot.threadId === null) refreshBots();
    openThread(result.value.threadId);
  };

  return (
    <View className={cn("flex-row items-center rounded-xl px-1", props.selected && "bg-subtle")}>
      <Pressable
        accessibilityLabel={bot.main ? gt("{name}, main bot", { name: bot.name }) : bot.name}
        accessibilityHint={props.environmentLabel}
        accessibilityRole="button"
        accessibilityValue={preview === null ? undefined : { text: preview }}
        accessibilityState={{
          selected: props.selected,
          disabled: bot.threadId === null || pending,
        }}
        className="min-h-16 flex-1 flex-row items-center gap-3 rounded-xl px-2.5 py-2 active:bg-subtle"
        disabled={bot.threadId === null || pending}
        onPress={() => {
          if (bot.threadId !== null) openThread(bot.threadId);
        }}
      >
        <BotMascot bot={bot} working={props.working} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <AppText className="shrink font-medium" numberOfLines={1} textRole="body">
              {bot.name}
            </AppText>
            {bot.main ? (
              <SymbolView name="star.fill" size={12} tintColorClassName="accent-icon-muted" />
            ) : null}
            {props.environmentLabel ? (
              <AppText
                className="ml-auto max-w-28 text-foreground-muted"
                numberOfLines={1}
                textRole="caption"
              >
                {props.environmentLabel}
              </AppText>
            ) : null}
          </View>
          {preview ? (
            <AppText className="text-foreground-muted" numberOfLines={1} textRole="footnote">
              {preview}
            </AppText>
          ) : null}
        </View>
      </Pressable>
      {pending ? (
        <View className={newChatControlClassName}>
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : canCreate ? (
        <Pressable
          accessibilityLabel={gt("New chat with {name}", { name: bot.name })}
          accessibilityRole="button"
          accessibilityState={{ disabled: !props.connected }}
          className={cn(newChatControlClassName, "rounded-xl active:bg-subtle")}
          disabled={!props.connected}
          onPress={() => void startChat()}
        >
          <SymbolView
            name="plus.bubble"
            size={21}
            tintColorClassName={props.connected ? "accent-icon-muted" : "accent-icon-subtle"}
          />
        </Pressable>
      ) : null}
    </View>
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
  const environmentById = new Map(props.environments.map((env) => [env.environmentId, env]));
  return (
    <View className="gap-1.5 px-3 pt-1 pb-4">
      <AppText
        accessibilityRole="header"
        className="px-3 py-1.5 font-semibold text-foreground-muted"
        textRole="label"
      >
        {gt("Bots")}
      </AppText>
      {props.bots.map((bot) => {
        const environment = environmentById.get(bot.environmentId);
        const threadKey =
          bot.threadId === null ? null : scopedThreadKey(bot.environmentId, bot.threadId);
        return (
          <BotRow
            key={JSON.stringify([bot.environmentId, bot.id])}
            bot={bot}
            selected={threadKey !== null && threadKey === props.selectedThreadKey}
            environmentLabel={props.environments.length > 1 ? environment?.label : undefined}
            connected={environment?.connectionState === "connected"}
            working={botIsWorking(threads, bot.id)}
          />
        );
      })}
    </View>
  );
}
