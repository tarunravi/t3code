import { useAtomRefresh } from "@effect/atom-react";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import {
  indexBotActivity,
  effectiveBotModel,
  type ActiveBotHelper,
} from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";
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
import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotMascot } from "./BotMascot";
import { botThreadPreview } from "./botPresentation";

type ScopedBot = EnvironmentBotSummary & { readonly environmentId: EnvironmentId };

const newChatControlClassName = "size-[44px] items-center justify-center android:size-[48px]";
const VISIBLE_HELPER_LIMIT = 2;

function modelLabelFor(config: ServerConfig | undefined, selection: ModelSelection) {
  return resolveSubagentMetadata({
    model: selection.model,
    provider: config?.providers.find((provider) => provider.instanceId === selection.instanceId),
  }).modelLabel;
}

function BotRow(props: {
  readonly bot: ScopedBot;
  readonly environmentLabel: string | undefined;
  readonly connected: boolean;
  readonly selected: boolean;
  readonly working: boolean;
  readonly modelLabel: string | null;
  readonly helperCountLabel: string | null;
  readonly preview: string | null;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { bot } = props;
  const { environmentId } = bot;
  const name = bot.main ? gt("{name}, main bot", { name: bot.name }) : bot.name;
  const metadata = [props.modelLabel, props.environmentLabel].filter(Boolean).join(" · ");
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
        accessibilityLabel={[name, props.modelLabel, props.environmentLabel, props.helperCountLabel]
          .filter(Boolean)
          .join(", ")}
        accessibilityRole="button"
        accessibilityValue={props.preview === null ? undefined : { text: props.preview }}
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
          </View>
          {metadata === "" ? null : (
            <AppText className="text-foreground-muted" numberOfLines={1} textRole="footnote">
              {metadata}
            </AppText>
          )}
          {props.preview ? (
            <AppText className="text-foreground-muted" numberOfLines={1} textRole="caption">
              {props.preview}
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
  const configs = useServerConfigs();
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
        const primaryThread =
          bot.threadId === null ? undefined : activity.thread(bot.environmentId, bot.threadId);
        const { working, helpers } = activity.forBot(bot.environmentId, bot.id, bot.threadId);
        const model = effectiveBotModel(bot);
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
              modelLabel={
                model === null ? null : modelLabelFor(configs.get(bot.environmentId), model)
              }
              helperCountLabel={helperCountLabel}
              preview={botThreadPreview(primaryThread?.source.latestVisibleMessage)}
            />
            {helperCountLabel === null ? null : (
              <View className="mt-1 mb-2 ms-8 border-s border-input-border ps-2">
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
