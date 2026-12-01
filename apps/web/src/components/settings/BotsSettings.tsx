import {
  AuthSettingsWriteScope,
  DEFAULT_BOT_MODEL_SETTINGS,
  type BotModelSettings,
  type ModelSelection,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { useQuietBotThreadShells } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { usePrimarySettingsAvailable, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { BotMascot } from "../bots/BotMascot";
import { BotSettingsForm } from "../bots/BotSettingsForm";
import { sameBotModel, useBotModelChoices, type BotModelRef } from "../bots/botModels";
import { archiveBot, loadBotRegistry, useBotRegistry, type BotCard } from "../bots/botRegistry";
import { botIsWorking, mainFirst } from "../bots/botSidebar.logic";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { useSearchableSetting } from "./settingsSearch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

/** Settings → Bots: model defaults every bot follows, then each bot's own settings. */
export function BotsSettings({ bot: handle }: { readonly bot?: string }) {
  const bots = useBotRegistry();
  const selected = handle === undefined ? null : bots.find((bot) => bot.handle === handle);
  return (
    <SettingsPageContainer>
      {selected ? (
        <BotDetail bot={selected} />
      ) : (
        <>
          <BotDefaultsSection />
          <BotListSection bots={bots} />
        </>
      )}
    </SettingsPageContainer>
  );
}

function useBotDefaults() {
  const choices = useBotModelChoices();
  const update = useUpdatePrimarySettings();
  const bots = choices.settings.bots ?? DEFAULT_BOT_MODEL_SETTINGS;
  const save = (next: BotModelSettings) =>
    update({ bots: next }, { onSaved: () => void loadBotRegistry() });
  return { choices, bots, save };
}

function BotDefaultsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const navigate = useNavigate();
  const available = usePrimarySettingsAvailable();
  const { choices, bots, save } = useBotDefaults();
  const { entries, environmentId, pickerStart } = choices;
  const parent = bots.parentModelSelection;
  const parentShown = parent ?? pickerStart;
  const openProviderSetup = (instanceId: ProviderInstanceId) => {
    if (environmentId)
      void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
  };
  const picker = (props: {
    readonly selection: BotModelRef | null;
    readonly ariaLabel: string;
    readonly label?: string;
    readonly onPick: (instanceId: ProviderInstanceId, model: string) => void;
    readonly selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
    readonly onToggle?: (instanceId: ProviderInstanceId, model: string) => void;
  }) => {
    const shown = props.selection ?? pickerStart;
    if (shown === null) {
      return <span className="text-sm text-muted-foreground">{gt("No providers available")}</span>;
    }
    return (
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={shown.instanceId as ProviderInstanceId}
        model={shown.model}
        lockedProvider={null}
        instanceEntries={entries}
        selectLogicalProvider={props.onToggle === undefined}
        modelOptionsByInstance={choices.optionsFor(shown)}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        triggerAriaLabel={props.ariaLabel}
        disabled={!available}
        {...(props.label === undefined ? {} : { triggerLabel: props.label })}
        {...(props.selectedModels === undefined ? {} : { selectedModels: props.selectedModels })}
        {...(props.onToggle === undefined ? {} : { onToggleModel: props.onToggle })}
        onOpenProviderSetup={openProviderSetup}
        onInstanceModelChange={props.onPick}
      />
    );
  };

  const fallbacks = bots.fallbackModelSelections;
  const moveFallback = (index: number, by: -1 | 1) => {
    const next = [...fallbacks];
    const [entry] = next.splice(index, 1);
    if (entry === undefined) return;
    next.splice(index + by, 0, entry);
    save({ ...bots, fallbackModelSelections: next });
  };
  const allowed = bots.subagentModels;
  const toggleAllowed = (instanceId: ProviderInstanceId, model: string) => {
    const current = allowed ?? [];
    const exists = current.some((entry) => sameBotModel(entry, { instanceId, model }));
    save({
      ...bots,
      subagentModels: exists
        ? current.filter((entry) => !sameBotModel(entry, { instanceId, model }))
        : [...current, { instanceId, model }],
    });
  };

  return (
    <SettingsSection {...setting("bot-defaults")}>
      <SettingsRow
        id="bot-parent-model"
        title={gt("Parent model")}
        description={gt(
          "The model bots run on unless a bot picks its own. Empty follows the default model for new threads.",
        )}
        resetAction={
          parent !== null ? (
            <SettingResetButton
              ariaLabel={gt("Reset bot parent model to default")}
              onClick={() => save({ ...bots, parentModelSelection: null })}
            />
          ) : null
        }
        control={picker({
          selection: parentShown,
          ariaLabel: gt("Bot parent model"),
          ...(parent === null ? { label: gt("Same as new threads") } : {}),
          onPick: (instanceId, model) =>
            save({
              ...bots,
              parentModelSelection: pickModelSelection(parent, instanceId, model),
            }),
        })}
      />
      <SettingsRow
        {...setting("bot-fallback-models")}
        description={gt(
          "Tried in order when the parent model's provider is unusable or out of usage.",
        )}
        control={picker({
          selection: null,
          ariaLabel: gt("Add a bot fallback model"),
          label: gt("Add fallback"),
          onPick: (instanceId, model) => {
            if (fallbacks.some((entry) => sameBotModel(entry, { instanceId, model }))) return;
            const added: ModelSelection = { instanceId, model };
            save({ ...bots, fallbackModelSelections: [...fallbacks, added] });
          },
        })}
      />
      {fallbacks.map((entry, index) => (
        <SettingsRow
          key={`${entry.instanceId}/${entry.model}`}
          className="ps-8"
          title={gt("{position}. {model}", {
            position: index + 1,
            model: choices.label(entry),
          })}
          description={choices.entryFor(entry)?.displayName}
          control={
            <div className="flex items-center gap-0.5">
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("Move {model} up", { model: choices.label(entry) })}
                disabled={index === 0}
                onClick={() => moveFallback(index, -1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("Move {model} down", { model: choices.label(entry) })}
                disabled={index === fallbacks.length - 1}
                onClick={() => moveFallback(index, 1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("Remove {model}", { model: choices.label(entry) })}
                onClick={() =>
                  save({
                    ...bots,
                    fallbackModelSelections: fallbacks.filter((_, at) => at !== index),
                  })
                }
              >
                <XIcon />
              </Button>
            </div>
          }
        />
      ))}
      <SettingsRow
        {...setting("bot-subagent-models")}
        description={
          allowed === null
            ? gt("Bots may hand work to any model.")
            : gt(
                "Bots may hand work only to these models. Shift-click in the picker to add or remove several.",
              )
        }
        control={
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {allowed === null
              ? null
              : picker({
                  selection: allowed[0] ?? null,
                  ariaLabel: gt("Bot subagent models"),
                  ...(allowed.length === 0 ? { label: gt("Choose models") } : {}),
                  selectedModels: allowed.map((entry) => ({
                    instanceId: entry.instanceId,
                    model: entry.model,
                  })),
                  onToggle: toggleAllowed,
                  onPick: toggleAllowed,
                })}
            <Switch
              checked={allowed !== null}
              disabled={!available}
              aria-label={gt("Restrict bot subagent models")}
              onCheckedChange={(restrict) =>
                save({ ...bots, subagentModels: restrict ? (allowed ?? []) : null })
              }
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

function BotListSection({ bots }: { readonly bots: readonly BotCard[] }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const navigate = useNavigate();
  const { label } = useBotModelChoices();
  const threads = useQuietBotThreadShells();
  return (
    <SettingsSection {...setting("bots")}>
      {bots.length === 0 ? <SettingsRow title={gt("No bots yet")} /> : null}
      {mainFirst(bots).map((bot) => (
        <SettingsRow
          key={bot.id}
          className="cursor-pointer hover:bg-accent/40"
          onClick={() => void navigate({ to: "/settings/bots", search: { bot: bot.handle } })}
          title={
            <span className="inline-flex items-center gap-2.5">
              <BotMascot
                shape={bot.shape}
                color={bot.color}
                size={20}
                working={botIsWorking(threads, bot.id)}
              />
              {bot.name}
              {bot.main ? (
                <span className="text-xs font-normal text-muted-foreground">
                  {gt("Main", { $context: "the main bot" })}
                </span>
              ) : null}
            </span>
          }
          description={<span className="block ps-7.5">{botModelSummary(gt, bot, label)}</span>}
          control={
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={gt("{name} settings", { name: bot.name })}
              onClick={(event) => {
                event.stopPropagation();
                void navigate({ to: "/settings/bots", search: { bot: bot.handle } });
              }}
            >
              <ChevronRightIcon />
            </Button>
          }
        />
      ))}
    </SettingsSection>
  );
}

/** "Uses default (X)" for a bot without its own model, else that model. */
function botModelSummary(
  gt: ReturnType<typeof useGT>,
  bot: BotCard,
  label: (selection: BotModelRef) => string,
): string {
  if (bot.preferredModel) return gt("Own model: {model}", { model: label(bot.preferredModel) });
  const fallback = bot.defaultModel ?? bot.effectiveModel;
  return fallback ? gt("Uses default ({model})", { model: label(fallback) }) : gt("Uses default");
}

function BotDetail({ bot }: { readonly bot: BotCard }) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietBotThreadShells();
  const back = () => void navigate({ to: "/settings/bots", search: {} });
  // The card's resolved models change when the defaults do, so read them fresh here.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the bot list from the server
  useEffect(() => {
    void loadBotRegistry();
  }, []);
  return (
    <>
      <SettingsSection
        title={bot.name}
        icon={
          <>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              className="-ms-2"
              aria-label={gt("Back to bots")}
              onClick={back}
            >
              <ArrowLeftIcon />
            </Button>
            <BotMascot
              shape={bot.shape}
              color={bot.color}
              size={20}
              working={botIsWorking(threads, bot.id)}
            />
          </>
        }
      >
        <BotSettingsForm
          key={bot.id}
          bot={bot}
          layout="page"
          working={botIsWorking(threads, bot.id)}
          onDone={back}
        />
      </SettingsSection>
      <BotDeleteSection key={bot.id} bot={bot} onDeleted={back} />
    </>
  );
}

function BotDeleteSection({
  bot,
  onDeleted,
}: {
  readonly bot: BotCard;
  readonly onDeleted: () => void;
}) {
  const gt = useGT();
  const canWrite = useEnvironmentScope(usePrimaryEnvironmentId(), AuthSettingsWriteScope);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const confirmDelete = async () => {
    if (!canWrite || pending) return;
    setPending(true);
    setFailed(false);
    const deleted = await archiveBot(bot.handle);
    if (deleted) {
      onDeleted();
      return;
    }
    setPending(false);
    setFailed(true);
  };

  return (
    <SettingsSection title={gt("Delete bot")} hideTitle>
      <SettingsRow
        title={gt("Delete bot")}
        description={gt("This removes the bot from your list. Its chats and memory are kept.")}
        control={
          <>
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={!canWrite}
              onClick={() => setOpen(true)}
            >
              {gt("Delete bot")}
            </Button>
            <AlertDialog
              open={open}
              onOpenChange={(next) => {
                if (pending) return;
                setFailed(false);
                setOpen(next);
              }}
            >
              <AlertDialogPopup>
                <AlertDialogHeader>
                  <AlertDialogTitle>{gt("Delete {name}?", { name: bot.name })}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {gt("This removes the bot from your list. Its chats and memory are kept.")}
                  </AlertDialogDescription>
                  {failed ? (
                    <p role="alert" className="text-sm text-destructive">
                      {gt("Could not delete bot")}
                    </p>
                  ) : null}
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogClose render={<Button variant="outline" disabled={pending} />}>
                    {gt("Cancel")}
                  </AlertDialogClose>
                  <Button
                    variant="destructive"
                    disabled={!canWrite || pending}
                    onClick={() => void confirmDelete()}
                  >
                    {gt("Delete bot")}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogPopup>
            </AlertDialog>
          </>
        }
      />
    </SettingsSection>
  );
}
