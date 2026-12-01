import { BOT_COLORS } from "@t3tools/bots/look";
import { BOT_CHARACTER_IDS, MAX_BOT_NAME, type BotCharacterId } from "@t3tools/bots/settings";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PlusIcon, StarIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { CollapsibleSectionHeader } from "~/components/ui/collapsible-section-header";
import { Input } from "~/components/ui/input";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import { Switch } from "~/components/ui/switch";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { useQuietBotThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import {
  createBot,
  loadBotRegistry,
  saveBotSettings,
  useBotRegistry,
  type BotCard,
} from "./botRegistry.ts";
import { botIsWorking, botPreview, mainFirst } from "./botSidebar.logic.ts";

const BOTS_SECTION_EXPANDED_KEY = "t3code:sidebar:bots-expanded";

/**
 * The "Threads" header under the bots, styled like the Settled and Working
 * headers. It shows only while the bots section does, so the thread list keeps
 * its plain look for anyone without bots.
 */
export function SidebarThreadsHeader(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <div className="relative mx-0.5 h-8" data-testid="sidebar-threads-header">
      <CollapsibleSectionHeader
        expanded={props.expanded}
        onClick={props.onToggle}
        data-testid="sidebar-threads-toggle"
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {gt("Threads", { $context: "sidebar section" })}
      </CollapsibleSectionHeader>
    </div>
  );
}

/** Amber star pinned to the main bot's mascot; the parent must be `relative`. */
function MainBotStar() {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt("Parent bot: its avatar is the main VTuber")}
      className="absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full border-2 border-sidebar bg-warning text-4xs leading-none text-white shadow-sm"
    >
      ★
    </span>
  );
}

function NewBotForm(props: { readonly onDone: (bot: BotCard | null) => void }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [shape, setShape] = useState("hex");
  const [color, setColor] = useState<string>(
    () => BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)]!.id,
  );
  const [characterMode, setCharacterMode] = useState(false);
  const [character, setCharacter] = useState<BotCharacterId>("custom");
  const [nameWasAuto, setNameWasAuto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (name.trim() === "" || saving) return;
    setSaving(true);
    const result = await createBot({
      name: name.trim(),
      shape,
      color,
      characterMode,
      character: characterMode ? character : "custom",
    });
    setSaving(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    props.onDone(result.bot);
  };

  return (
    <form
      className="mx-1 mb-1 flex flex-col gap-2 rounded-lg border border-border bg-card p-2"
      aria-label={gt("New bot")}
      data-new-bot-form
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="flex items-center gap-2">
        <BotMascot shape={shape} color={color} size={32} />
        <Input
          size="compact"
          autoFocus
          maxLength={MAX_BOT_NAME}
          aria-label={gt("Bot name")}
          placeholder={gt("Name your bot")}
          value={name}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setNameWasAuto(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") props.onDone(null);
          }}
        />
      </div>
      <BotLookPicker
        shape={shape}
        color={color}
        onShapeChange={setShape}
        onColorChange={setColor}
      />
      <label className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{gt("Character Mode")}</span>
        <Switch
          size="sm"
          checked={characterMode}
          onCheckedChange={setCharacterMode}
          aria-label={gt("Character Mode")}
        />
      </label>
      {characterMode ? (
        <div className="flex flex-col gap-1">
          <span id="new-bot-character-label" className="text-xs text-muted-foreground">
            {gt("Character")}
          </span>
          <RadioGroup
            aria-labelledby="new-bot-character-label"
            value={character}
            onValueChange={(value) => {
              const next = value as BotCharacterId;
              setCharacter(next);
              const presetName = next === "lumi" ? "Lumi" : next === "kai" ? "Kai" : null;
              if (presetName !== null && (name.trim() === "" || nameWasAuto)) {
                setName(presetName);
                setNameWasAuto(true);
              } else if (presetName === null && nameWasAuto) {
                setName("");
                setNameWasAuto(false);
              }
            }}
            className="grid grid-cols-3"
          >
            {BOT_CHARACTER_IDS.map((option) => (
              <label
                key={option}
                className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-1.5 py-1 text-xs has-data-checked:border-ring/60 has-data-checked:bg-accent/40"
              >
                <Radio value={option} className="size-3.5" />
                {option === "custom" ? gt("Custom") : option === "lumi" ? gt("Lumi") : gt("Kai")}
              </label>
            ))}
          </RadioGroup>
        </div>
      ) : null}
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-1">
        <Button type="button" size="compact" variant="ghost" onClick={() => props.onDone(null)}>
          {gt("Cancel")}
        </Button>
        <Button type="submit" size="compact" disabled={name.trim() === "" || saving}>
          {gt("Create bot")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The bots, one row each, in their own section above the thread list. A bot
 * has one conversation: its row opens it in the chat view and leaves the thread
 * list alone. The star marks the parent bot, whose avatar is the main VTuber; a
 * row's hover star moves it there.
 */
export function BotsSidebarSection(props: {
  readonly activeThreadId: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const threads = useQuietBotThreadShells();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canCreate = useEnvironmentScope(primaryEnvironmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useLocalStorage(BOTS_SECTION_EXPANDED_KEY, true, Schema.Boolean);
  const [creating, setCreating] = useState(false);
  const unlistedBotIds = threads
    .filter(
      (thread) =>
        thread.environmentId === primaryEnvironmentId &&
        thread.source.managedByBotId !== undefined &&
        !bots.some((bot) => bot.id === thread.source.managedByBotId),
    )
    .map((thread) => thread.source.managedByBotId)
    .sort()
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new bot thread invalidates the HTTP bot registry
  useEffect(() => {
    if (unlistedBotIds !== "") void loadBotRegistry({ refresh: true });
  }, [unlistedBotIds]);

  // Bot threads live on the primary environment; a bot's own shell says so once it has one.
  const environmentFor = (bot: BotCard): EnvironmentId | null =>
    threads.find((thread) => thread.source.managedByBotId === bot.id)?.environmentId ??
    primaryEnvironmentId;

  const openBot = (bot: BotCard) => {
    const environmentId = environmentFor(bot);
    if (bot.threadId === null || environmentId === null) return;
    props.onOpenThread({ environmentId, threadId: bot.threadId as ThreadId });
  };

  return (
    <section
      // Cancels the fixed header's bottom inset so "Threads" stacks right under the bots.
      className="-mb-[var(--sidebar-content-inset)] flex flex-col"
      aria-label={gt("Bots")}
      data-bots-section
    >
      {/* Same box as the Settled header, so the count and chevron line up with it. */}
      <div className="group/bots-header relative mx-0.5 h-8">
        <CollapsibleSectionHeader
          expanded={open}
          onClick={() => setOpen(!open)}
          data-testid="sidebar-bots-toggle"
          accessory={<span className="font-normal tabular-nums">{bots.length}</span>}
        >
          {gt("Bots", { $context: "sidebar section" })}
        </CollapsibleSectionHeader>
        {/* Over the header's empty middle, so the header keeps the Settled layout. */}
        {canCreate ? (
          <div
            className={cn(
              "absolute inset-y-0 end-12 flex items-center",
              bots.length > 0 &&
                "opacity-0 group-hover/bots-header:opacity-100 group-focus-within/bots-header:opacity-100 has-[[aria-expanded=true]]:opacity-100 max-sm:opacity-100",
            )}
          >
            <SharedTooltipTrigger
              label={gt("New bot")}
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("New bot")}
                  aria-expanded={creating}
                  onClick={() => setCreating(!creating)}
                />
              }
            >
              <PlusIcon />
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </div>
      {canCreate && creating ? (
        <NewBotForm
          onDone={(bot) => {
            setCreating(false);
            if (bot === null) return;
            setOpen(true);
            openBot(bot);
          }}
        />
      ) : null}
      {open ? (
        <ul className="flex flex-col gap-px" aria-label={gt("Bots")}>
          {bots.length === 0 ? (
            <li className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
              {gt("No bots yet")}
            </li>
          ) : null}
          {mainFirst(bots).map((bot) => {
            const active = bot.threadId !== null && bot.threadId === props.activeThreadId;
            return (
              <li
                key={bot.id}
                className={cn(
                  "group/bot relative flex items-center rounded-lg",
                  active
                    ? "bg-sidebar-row-selected text-sidebar-foreground"
                    : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover",
                )}
                data-bot-row={bot.handle}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  aria-current={active ? "page" : undefined}
                  aria-label={gt("Chat with {name}", { name: bot.name })}
                  onClick={() => openBot(bot)}
                >
                  <span className="relative shrink-0">
                    <BotMascot
                      shape={bot.shape}
                      color={bot.color}
                      size={30}
                      working={botIsWorking(threads, bot.id)}
                    />
                    {bot.main ? <MainBotStar /> : null}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{bot.name}</span>
                    <span className="truncate text-xs text-sidebar-muted-foreground">
                      {botPreview(threads, bot.id) ?? gt("Say hi")}
                    </span>
                  </span>
                </button>
                {bot.main ? null : (
                  <div className="flex shrink-0 items-center pe-1 opacity-0 group-hover/bot:opacity-100 group-focus-within/bot:opacity-100 max-sm:opacity-100">
                    <SharedTooltipTrigger
                      label={gt("Make {name} the parent bot", { name: bot.name })}
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt("Make {name} the parent bot", { name: bot.name })}
                          onClick={() => void saveBotSettings(bot.handle, { main: true })}
                        />
                      }
                    >
                      <StarIcon />
                    </SharedTooltipTrigger>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
