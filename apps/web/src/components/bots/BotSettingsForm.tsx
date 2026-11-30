import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { saveBotSettings, type BotCard } from "./botRegistry.ts";

/**
 * Mascot look, preferred model, daily token cap, Cubism model path and voice for
 * one bot. Empty fields clear the setting. Saved with `PATCH /api/bots/<handle>`.
 */
export function BotSettingsForm(props: { readonly bot: BotCard; readonly onDone: () => void }) {
  const gt = useGT();
  const { bot } = props;
  const [instanceId, setInstanceId] = useState(bot.preferredModel?.instanceId ?? "");
  const [model, setModel] = useState(bot.preferredModel?.model ?? "");
  const [cap, setCap] = useState(bot.dailyTokenCap === null ? "" : String(bot.dailyTokenCap));
  const [modelPath, setModelPath] = useState(bot.configuredModelPath ?? "");
  const [voice, setVoice] = useState(bot.configuredVoice ?? "");
  const [shape, setShape] = useState(bot.shape);
  const [color, setColor] = useState(bot.color);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const trimmedCap = cap.trim();
    const parsedCap = trimmedCap === "" ? null : Number(trimmedCap);
    if (parsedCap !== null && (!Number.isInteger(parsedCap) || parsedCap < 0)) {
      setError(gt("The daily cap is a whole number of tokens."));
      return;
    }
    const hasModel = instanceId.trim() !== "" || model.trim() !== "";
    if (hasModel && (instanceId.trim() === "" || model.trim() === "")) {
      setError(gt("Fill in both provider instance and model, or neither."));
      return;
    }
    setSaving(true);
    const failure = await saveBotSettings(bot.handle, {
      preferredModel: hasModel ? { instanceId: instanceId.trim(), model: model.trim() } : null,
      dailyTokenCap: parsedCap,
      modelPath: modelPath.trim() === "" ? null : modelPath.trim(),
      voice: voice.trim() === "" ? null : voice.trim().toLowerCase(),
      ...(shape === bot.shape ? {} : { shape }),
      ...(color === bot.color ? {} : { color }),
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
      className="flex flex-col gap-1.5 px-3 pb-3 text-xs"
      aria-label={gt("{name} settings", { name: bot.name })}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-start gap-2">
        <BotMascot shape={shape} color={color} size={32} />
        <BotLookPicker
          shape={shape}
          color={color}
          onShapeChange={setShape}
          onColorChange={setColor}
        />
      </div>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Provider instance")}</span>
        <Input
          size="compact"
          value={instanceId}
          placeholder="grok"
          onChange={(event) => setInstanceId(event.currentTarget.value)}
        />
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-muted-foreground">{gt("Model")}</span>
        <Input
          size="compact"
          value={model}
          placeholder="grok-4.7"
          onChange={(event) => setModel(event.currentTarget.value)}
        />
      </label>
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
      {error === null ? null : <p className="text-destructive">{error}</p>}
      <div className="flex justify-end gap-1 pt-1">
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
