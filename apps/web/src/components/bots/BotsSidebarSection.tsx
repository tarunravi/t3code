import { BOT_COLORS } from "@t3tools/bots/look";
import { MAX_BOT_NAME } from "@t3tools/bots/settings";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, SquarePenIcon, StarIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import {
  createBot,
  saveBotSettings,
  startBotThread,
  useBotRegistry,
  type BotCard,
} from "./botRegistry.ts";
import { botIsWorking, botPreview, mainFirst } from "./botSidebar.logic.ts";
import { selectBot, useBotView } from "./botViewStore.ts";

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
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const create = async () => {
    if (name.trim() === "" || saving) return;
    setSaving(true);
    const result = await createBot({ name: name.trim(), shape, color });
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
          onChange={(event) => setName(event.currentTarget.value)}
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
 * The bots, one row each, above the thread list. Picking a bot opens its own
 * thread and narrows the list below to that bot's threads; picking it again,
 * or "All threads", shows every thread. The star marks the parent bot, whose
 * avatar is the main VTuber; a row's hover star moves it there.
 */
export function BotsSidebarSection(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const { selectedBotId } = useBotView();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [open, setOpen] = useState(true);
  const [creating, setCreating] = useState(false);
  if (bots.length === 0) return null;
  const selected = bots.find((bot) => bot.id === selectedBotId) ?? null;

  // Bot threads live on the primary environment; a bot's own shell says so once it has one.
  const environmentFor = (bot: BotCard): EnvironmentId | null =>
    props.threads.find((thread) => thread.source.managedByBotId === bot.id)?.environmentId ??
    primaryEnvironmentId;

  const openThread = (bot: BotCard, threadId: string | null) => {
    const environmentId = environmentFor(bot);
    if (threadId === null || environmentId === null) return;
    props.onOpenThread({ environmentId, threadId: threadId as ThreadId });
  };

  const pick = (bot: BotCard) => {
    if (bot.id === selectedBotId) {
      selectBot(null);
      return;
    }
    selectBot(bot.id);
    openThread(bot, bot.threadId);
  };

  const newThread = async (bot: BotCard) => {
    selectBot(bot.id);
    openThread(bot, await startBotThread(bot.handle));
  };

  return (
    <div className="flex flex-col pt-1" data-bots-section>
      <div className="flex items-center gap-1 px-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? gt("Collapse bots") : gt("Expand bots")}
          className="flex items-center py-1 text-sidebar-muted-foreground hover:text-sidebar-foreground"
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
        </button>
        <span className="flex flex-1 items-center gap-1 py-1 text-xs font-medium text-sidebar-muted-foreground">
          {gt("Bots")}
          <span className="text-sidebar-muted-foreground/70">{bots.length}</span>
        </span>
        {selected === null ? null : (
          <Button variant="ghost-muted" size="xs" onClick={() => selectBot(null)}>
            {gt("All threads")}
          </Button>
        )}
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
      {creating ? (
        <NewBotForm
          onDone={(bot) => {
            setCreating(false);
            if (bot === null) return;
            setOpen(true);
            selectBot(bot.id);
            openThread(bot, bot.threadId);
          }}
        />
      ) : null}
      {open ? (
        <ul className="flex flex-col gap-px px-1 pb-1" aria-label={gt("Bots")}>
          {mainFirst(bots).map((bot) => {
            const active = bot.id === selectedBotId;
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
                  className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-lg"
                  aria-pressed={active}
                  aria-label={gt("Show {name}'s threads", { name: bot.name })}
                  onClick={() => pick(bot)}
                >
                  <span className="relative shrink-0">
                    <BotMascot
                      shape={bot.shape}
                      color={bot.color}
                      size={30}
                      working={botIsWorking(props.threads, bot.id)}
                    />
                    {bot.main ? <MainBotStar /> : null}
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{bot.name}</span>
                    <span className="truncate text-xs text-sidebar-muted-foreground">
                      {botPreview(props.threads, bot.id) ?? gt("Say hi")}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center pe-1 opacity-0 group-hover/bot:opacity-100 group-focus-within/bot:opacity-100 max-sm:opacity-100">
                  <SharedTooltipTrigger
                    label={gt("New thread with {name}", { name: bot.name })}
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("New thread with {name}", { name: bot.name })}
                        onClick={() => void newThread(bot)}
                      />
                    }
                  >
                    <SquarePenIcon />
                  </SharedTooltipTrigger>
                  {bot.main ? null : (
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
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
