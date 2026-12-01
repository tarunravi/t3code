import type { ProviderInstanceId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { ProviderModelPicker } from "../chat/ProviderModelPicker.tsx";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout.tsx";
import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { sameBotModel, useBotModelChoices, type BotModelRef } from "./botModels.ts";
import { saveBotSettings, type BotCard } from "./botRegistry.ts";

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
        "flex min-w-0 flex-col wrap-anywhere",
        page ? "gap-3 px-3 py-3 text-sm sm:px-4 [&>label]:max-w-md" : "gap-1.5 px-3 pb-3 text-xs",
      )}
      aria-label={gt("{name} settings", { name: bot.name })}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
        <BotMascot shape={shape} color={color} size={32} working={props.working ?? false} />
        <BotLookPicker
          shape={shape}
          color={color}
          onShapeChange={setShape}
          onColorChange={setColor}
        />
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Model")}</span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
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
              {...(page ? { triggerClassName: SETTINGS_PICKER_TRIGGER_CLASSNAME } : {})}
              triggerAriaLabel={gt("{name}'s model", { name: bot.name })}
              {...(preferred === null ? { triggerLabel: defaultLabel } : {})}
              onInstanceModelChange={(instanceId, model) => setPreferred({ instanceId, model })}
            />
          )}
          {preferred === null ? null : (
            <Button type="button" variant="ghost" size="compact" onClick={() => setPreferred(null)}>
              {gt("Use default")}
            </Button>
          )}
        </div>
      </div>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Daily token cap")}</span>
        <Input
          size="compact"
          inputMode="numeric"
          value={cap}
          placeholder={gt("No cap")}
          onChange={(event) => setCap(event.currentTarget.value)}
        />
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Avatar model path")}</span>
        <Input
          size="compact"
          value={modelPath}
          placeholder={bot.modelPath ?? "avatar/model/model3.json"}
          onChange={(event) => setModelPath(event.currentTarget.value)}
        />
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Voice")}</span>
        <Input
          size="compact"
          value={voice}
          placeholder={bot.voice ?? "ara"}
          onChange={(event) => setVoice(event.currentTarget.value)}
        />
      </label>
      <label className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span>{gt("Character Mode")}</span>
          <span className="text-muted-foreground">
            {gt("Opens {name} with the character in the middle and the chat beside it.", {
              name: bot.name,
            })}
          </span>
        </span>
        <Switch
          size="sm"
          checked={characterMode}
          onCheckedChange={(checked) => setCharacterMode(Boolean(checked))}
          aria-label={gt("Character Mode")}
          data-bot-character-mode
        />
      </label>
      {desktop ? (
        <label className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span>{gt("Desktop pet")}</span>
            <span className="text-muted-foreground">
              {gt("Shows {name} on your desktop while you are away from this chat.", {
                name: bot.name,
              })}
            </span>
          </span>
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
        </label>
      ) : null}
      {error === null ? null : <p className="text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-1 pt-1">
        <Button type="button" variant="ghost" size="compact" onClick={props.onDone}>
          {gt("Cancel")}
        </Button>
        <Button type="submit" size="compact" disabled={saving}>
          {gt("Save")}
        </Button>
      </div>
    </form>
  );
}
