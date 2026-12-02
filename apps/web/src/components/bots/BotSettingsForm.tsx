import type { ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { ProviderModelPicker } from "../chat/ProviderModelPicker.tsx";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "../settings/settingsLayout.tsx";
import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { sameBotModel, useBotModelChoices, type BotModelRef } from "./botModels.ts";
import { saveBotSettings, type BotCard } from "./botRegistry.ts";

const toggleRowClassName =
  "px-4 [&_h3]:text-xs [&>div:first-child]:flex [&>div:first-child]:flex-row [&>div:first-child]:items-center [&>div:first-child>div:last-child]:w-auto";

/**
 * Mascot look, model, daily token cap, Cubism model path and voice for one bot.
 * Empty fields clear the setting; a bot without its own model follows Settings →
 * Bots. Saved with `PATCH /api/bots/<handle>`.
 */
export function BotSettingsForm(props: {
  readonly bot: BotCard;
  readonly onDone: () => void;
  /** `panel` is the compact form beside the character; `page` is Settings → Bots. */
  readonly layout?: "panel" | "page";
  readonly working?: boolean;
}) {
  const gt = useGT();
  const { bot } = props;
  const page = props.layout === "page";
  const choices = useBotModelChoices();
  const [preferred, setPreferred] = useState<BotModelRef | null>(bot.preferredModel ?? null);
  const [cap, setCap] = useState(bot.dailyTokenCap === null ? "" : String(bot.dailyTokenCap));
  const [modelPath, setModelPath] = useState(bot.configuredModelPath ?? "");
  const [voice, setVoice] = useState(bot.configuredVoice ?? "");
  const [shape, setShape] = useState(bot.shape);
  const [color, setColor] = useState(bot.color);
  const [characterMode, setCharacterMode] = useState(bot.characterMode === true);
  // Null follows Character Mode; the switch shows the resolved value.
  const [pet, setPet] = useState<boolean | null>(bot.configuredPet ?? null);
  const petShown = pet ?? characterMode;
  const desktop = typeof window !== "undefined" && window.desktopBridge !== undefined;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const defaultModel = bot.defaultModel ?? (bot.preferredModel ? null : bot.effectiveModel) ?? null;
  const defaultLabel = defaultModel
    ? gt("Uses default ({model})", { model: choices.label(defaultModel) })
    : gt("Uses default");
  const shownModel = preferred ?? defaultModel ?? choices.pickerStart;
  const fallbackLabel =
    preferred !== null &&
    sameBotModel(preferred, bot.preferredModel ?? null) &&
    bot.effectiveModel !== undefined &&
    !sameBotModel(preferred, bot.effectiveModel)
      ? gt("Effective model: {model}", { model: choices.label(bot.effectiveModel) })
      : undefined;
  const fieldClassName = cn("w-full min-w-0", page && "@min-[32rem]/settings-row:w-56");
  const field = (title: string, control: ReactNode, description?: string) =>
    page ? (
      <SettingsRow title={title} control={control} description={description} />
    ) : (
      <div className="flex min-w-0 flex-col gap-1.5 px-4 py-2.5">
        <span className="font-medium text-foreground">{title}</span>
        {control}
        {description === undefined ? null : <p className="text-muted-foreground">{description}</p>}
      </div>
    );
  const capTitle = gt("Daily token cap");
  const pathTitle = gt("Avatar model path");
  const voiceTitle = gt("Voice");

  const save = async () => {
    const trimmedCap = cap.trim();
    const parsedCap = trimmedCap === "" ? null : Number(trimmedCap);
    if (parsedCap !== null && (!Number.isInteger(parsedCap) || parsedCap < 0)) {
      setError(gt("The daily cap is a whole number of tokens."));
      return;
    }
    setSaving(true);
    const failure = await saveBotSettings(bot.handle, {
      ...(sameBotModel(preferred, bot.preferredModel ?? null) ? {} : { preferredModel: preferred }),
      dailyTokenCap: parsedCap,
      modelPath: modelPath.trim() === "" ? null : modelPath.trim(),
      voice: voice.trim() === "" ? null : voice.trim().toLowerCase(),
      ...(shape === bot.shape ? {} : { shape }),
      ...(color === bot.color ? {} : { color }),
      ...(characterMode === (bot.characterMode === true) ? {} : { characterMode }),
      ...(pet === (bot.configuredPet ?? null) ? {} : { pet }),
    });
    setSaving(false);
    if (failure !== null) {
      setError(failure);
      return;
    }
    props.onDone();
  };

  return (
    <form
      className={cn(
        "min-w-0 divide-y divide-border/50 wrap-anywhere",
        page ? "text-sm" : "text-xs",
      )}
      aria-label={gt("{name} settings", { name: bot.name })}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SettingsRow title={gt("Appearance")} className={page ? "pb-3" : "px-4 pb-3 [&_h3]:text-xs"}>
        <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
          <BotMascot shape={shape} color={color} size={36} working={props.working ?? false} />
          <BotLookPicker
            shape={shape}
            color={color}
            onShapeChange={setShape}
            onColorChange={setColor}
          />
        </div>
      </SettingsRow>
      {field(
        gt("Model"),
        <div className={cn(fieldClassName, "flex flex-col gap-1.5")}>
          {shownModel === null ? (
            <span className="text-muted-foreground">{gt("No providers available")}</span>
          ) : (
            <ProviderModelPicker
              environmentId={choices.environmentId}
              activeInstanceId={shownModel.instanceId as ProviderInstanceId}
              model={shownModel.model}
              lockedProvider={null}
              instanceEntries={choices.entries}
              selectLogicalProvider
              modelOptionsByInstance={choices.optionsFor(shownModel)}
              popupAlign="start"
              triggerClassName={cn(
                SETTINGS_PICKER_TRIGGER_CLASSNAME,
                "h-7.5 w-full rounded-md px-2.5 text-start text-xs sm:max-w-none sm:text-xs",
              )}
              triggerSuffix={<ChevronDownIcon aria-hidden data-composer-control-chevron />}
              triggerAriaLabel={gt("{name}'s model", { name: bot.name })}
              {...(preferred === null ? { triggerLabel: defaultLabel } : {})}
              onInstanceModelChange={(instanceId, model) => setPreferred({ instanceId, model })}
            />
          )}
          {preferred === null ? null : (
            <Button
              type="button"
              variant="ghost"
              size="compact"
              className="self-end"
              onClick={() => setPreferred(null)}
            >
              {gt("Use default")}
            </Button>
          )}
        </div>,
        fallbackLabel,
      )}
      {field(
        capTitle,
        <Input
          className={fieldClassName}
          size="compact"
          aria-label={capTitle}
          inputMode="numeric"
          value={cap}
          placeholder={gt("No cap")}
          onChange={(event) => setCap(event.currentTarget.value)}
        />,
      )}
      {field(
        pathTitle,
        <Input
          className={fieldClassName}
          size="compact"
          aria-label={pathTitle}
          value={modelPath}
          placeholder={bot.modelPath ?? "avatar/model/model3.json"}
          onChange={(event) => setModelPath(event.currentTarget.value)}
        />,
      )}
      {field(
        voiceTitle,
        <Input
          className={fieldClassName}
          size="compact"
          aria-label={voiceTitle}
          value={voice}
          placeholder={bot.voice ?? "ara"}
          onChange={(event) => setVoice(event.currentTarget.value)}
        />,
      )}
      <SettingsRow
        title={gt("Character Mode")}
        description={gt("Opens {name} with the character in the middle and the chat beside it.", {
          name: bot.name,
        })}
        className={page ? undefined : toggleRowClassName}
        control={
          <Switch
            size="sm"
            checked={characterMode}
            onCheckedChange={(checked) => setCharacterMode(Boolean(checked))}
            aria-label={gt("Character Mode")}
            data-bot-character-mode
          />
        }
      />
      {desktop ? (
        <SettingsRow
          title={gt("Desktop pet")}
          description={gt("Shows {name} on your desktop while you are away from this chat.", {
            name: bot.name,
          })}
          className={page ? undefined : toggleRowClassName}
          control={
            <Switch
              size="sm"
              checked={petShown}
              // Back in step with Character Mode drops the override, so the pet follows it again.
              onCheckedChange={(checked) =>
                setPet(Boolean(checked) === characterMode ? null : Boolean(checked))
              }
              aria-label={gt("Desktop pet")}
              data-bot-pet
            />
          }
        />
      ) : null}
      <div className={cn("space-y-2 py-3", page ? "px-3 sm:px-4" : "px-4")}>
        {error === null ? null : <p className="text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="compact" onClick={props.onDone}>
            {gt("Cancel")}
          </Button>
          <Button type="submit" size="compact" disabled={saving}>
            {gt("Save")}
          </Button>
        </div>
      </div>
    </form>
  );
}
