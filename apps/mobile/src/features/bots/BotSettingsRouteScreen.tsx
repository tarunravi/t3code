import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import {
  automaticRoutingModelOption,
  buildModelOptions,
  modelOptionForSelection,
} from "../../lib/modelOptions";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { archiveBot, botListAtom, updateBotModel } from "../../state/bots";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { BotMascot } from "./BotMascot";

export type BotSettingsParams = {
  readonly environmentId: EnvironmentId;
  readonly handle: string;
  readonly chooseModel?: boolean;
};

type BotModel = NonNullable<EnvironmentBotSummary["preferredModel"]>;

export function BotSettingsRouteScreen({ route }: StaticScreenProps<BotSettingsParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, handle, chooseModel } = route.params;
  const roster = useEnvironmentQuery(botListAtom(environmentId));
  const bot = roster.data?.bots.find((entry) => entry.handle === handle);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const config = useEnvironmentServerConfig(environmentId);
  const saveModel = useAtomCommand(updateBotModel, { reportFailure: false });
  const archive = useAtomCommand(archiveBot, { reportFailure: false });
  const [pending, setPending] = useState(false);

  if (!bot) {
    return (
      <SettingsScreen title={gt("Bot settings")}>
        <AppText className="px-5 py-4 text-foreground-muted">
          {roster.error ??
            (roster.isPending ? gt("Loading…") : gt("This bot is no longer available."))}
        </AppText>
      </SettingsScreen>
    );
  }

  const preferred = bot.preferredModel ?? null;
  const defaultModel = bot.defaultModel ?? (preferred === null ? bot.effectiveModel : null) ?? null;
  const options = buildModelOptions(config, preferred ?? defaultModel, undefined, null);
  const modelLabel = (model: BotModel) =>
    modelOptionForSelection(options, model)?.label ?? model.model;
  const defaultLabel = defaultModel
    ? gt("Uses default ({model})", { model: modelLabel(defaultModel) })
    : gt("Uses default");
  const effective = bot.effectiveModel;
  const modelValue =
    preferred === null
      ? defaultLabel
      : effective !== undefined &&
          (preferred.instanceId !== effective.instanceId || preferred.model !== effective.model)
        ? gt("Preferred model: {preferred}. Effective model: {effective}.", {
            preferred: modelLabel(preferred),
            effective: modelLabel(effective),
          })
        : modelLabel(preferred);
  const disabled = !canWrite || pending;
  const target = { environmentId, input: { handle } };

  const updateModel = async (model: BotModel | null) => {
    if (disabled) return;
    setPending(true);
    const result = await saveModel({
      environmentId,
      input: {
        handle,
        preferredModel: model && { instanceId: model.instanceId, model: model.model },
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      roster.refresh();
      if (navigation.isFocused()) navigation.goBack();
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt("Could not save the bot model"));
    }
  };

  const deleteBot = async () => {
    if (disabled) return;
    setPending(true);
    const result = await archive(target);
    setPending(false);
    if (result._tag === "Success") {
      roster.refresh();
      if (navigation.isFocused()) navigation.goBack();
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt("Could not delete bot"));
    }
  };

  if (chooseModel) {
    return (
      <BotModelPicker
        options={options}
        defaultLabel={defaultLabel}
        preferred={preferred}
        disabled={disabled}
        onSelect={(model) => void updateModel(model)}
      />
    );
  }

  return (
    <SettingsScreen title={gt("Bot settings")}>
      <ScreenScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1">
        <View className="gap-6 px-4 py-4">
          <View
            accessible
            accessibilityRole="header"
            accessibilityLabel={bot.main ? gt("{name}, main bot", { name: bot.name }) : bot.name}
            className="flex-row items-center gap-3 px-2"
          >
            <BotMascot bot={bot} />
            <AppText className="min-w-0 shrink font-semibold" textRole="title">
              {bot.name}
            </AppText>
            {bot.main ? (
              <SymbolView name="star.fill" size={13} tintColorClassName="accent-icon-muted" />
            ) : null}
          </View>
          <SettingsSection>
            <SettingsRow
              icon="brain"
              label={gt("Model")}
              value={modelValue}
              valuePosition="below"
              disabled={disabled}
              onPress={() =>
                navigation.dispatch(
                  StackActions.push("BotSettings", { ...route.params, chooseModel: true }),
                )
              }
            />
          </SettingsSection>
          <SettingsSection>
            <ListActionRow
              label={gt("Delete bot")}
              icon="trash"
              tone="danger"
              disabled={!canWrite}
              loading={pending}
              onPress={() =>
                Dialog.confirm({
                  title: gt("Delete {name}?", { name: bot.name }),
                  message: gt(
                    "This removes the bot from your list. Its chats and memory are kept.",
                  ),
                  confirmText: gt("Delete bot"),
                  destructive: true,
                  onConfirm: () => void deleteBot(),
                })
              }
            />
          </SettingsSection>
        </View>
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function BotModelPicker(props: {
  readonly options: ReturnType<typeof buildModelOptions>;
  readonly defaultLabel: string;
  readonly preferred: BotModel | null;
  readonly disabled: boolean;
  readonly onSelect: (model: BotModel | null) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt("Find a model"),
    clearAccessibilityLabel: gt("Clear model search"),
    mode: "inline" as const,
    compactToolbar: true,
  };
  const searchInset = useSearchToolbarInset(search);
  const needle = query.trim().toLocaleLowerCase();
  const models = props.options.filter(
    (option) =>
      !option.isUnavailable &&
      `${option.label} ${option.selection.model} ${option.providerLabel}`
        .toLocaleLowerCase()
        .includes(needle),
  );

  return (
    <SettingsScreen title={gt("Model")} search={search}>
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={models}
        keyExtractor={(option) => option.key}
        estimatedItemSize={56}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: searchInset + 16,
        }}
        ListHeaderComponent={
          needle === "" ? (
            <View className="mb-4">
              <SelectionRow
                title={props.defaultLabel}
                selected={props.preferred === null}
                disabled={props.disabled}
                isFirst
                isLast
                onPress={() => props.onSelect(null)}
              />
            </View>
          ) : null
        }
        ListEmptyComponent={
          <AppText className="p-4 text-center text-foreground-muted">
            {gt("No matching models")}
          </AppText>
        }
        renderItem={({ item, index }) => (
          <SelectionRow
            title={item.label}
            subtitle={item.providerLabel}
            selected={modelOptionForSelection([item], props.preferred) !== undefined}
            disabled={props.disabled || item.providerUpdateRequired !== undefined}
            isFirst={index === 0}
            isLast={index === models.length - 1}
            onPress={() => props.onSelect(automaticRoutingModelOption(item).selection)}
          />
        )}
      />
    </SettingsScreen>
  );
}
