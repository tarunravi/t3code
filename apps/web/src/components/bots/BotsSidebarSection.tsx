import { BOT_COLORS } from "@t3tools/bots/look";
import { BOT_CHARACTER_IDS, MAX_BOT_NAME, type BotCharacterId } from "@t3tools/bots/settings";
import {
  effectiveBotModel,
  indexBotActivity,
  isBotHelperThread,
} from "@t3tools/client-runtime/state/models";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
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
import type { ProviderInstanceEntry } from "~/providerInstances";
import { useQuietThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { BotLookPicker } from "./BotLookPicker.tsx";
import { BotMascot } from "./BotMascot.tsx";
import { sameBotModel } from "./botModels.ts";
import {
  createBot,
  loadBotRegistry,
  saveBotSettings,
  useBotRegistry,
  type BotCard,
} from "./botRegistry.ts";
import { botPreview, mainFirst } from "./botSidebar.logic.ts";

const BOTS_SECTION_EXPANDED_KEY = "t3code:sidebar:bots-expanded";
const VISIBLE_HELPER_LIMIT = 3;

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
  readonly activeThread: ScopedThreadRef | null;
  readonly providersByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, Pick<ProviderInstanceEntry, "driverKind" | "models">>
  >;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const threads = useQuietThreadShells(true);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canCreate = useEnvironmentScope(primaryEnvironmentId, AuthSettingsWriteScope);
  const [open, setOpen] = useLocalStorage(BOTS_SECTION_EXPANDED_KEY, true, Schema.Boolean);
  const [creating, setCreating] = useState(false);
  const activityIndex = indexBotActivity(threads);
  const listedBotIds = new Set(bots.map((bot) => bot.id));
  const unlistedBotIds = [
    ...new Set(
      threads.flatMap((thread) => {
        const id = thread.source.managedByBotId;
        return thread.environmentId === primaryEnvironmentId &&
          id !== undefined &&
          !isBotHelperThread(thread) &&
          !listedBotIds.has(id)
          ? [id]
          : [];
      }),
    ),
  ]
    .sort()
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new bot thread invalidates the HTTP bot registry
  useEffect(() => {
    if (unlistedBotIds !== "") void loadBotRegistry({ refresh: true });
  }, [unlistedBotIds]);

  const openBot = (bot: BotCard) => {
    if (bot.threadId === null || primaryEnvironmentId === null) return;
    props.onOpenThread({ environmentId: primaryEnvironmentId, threadId: bot.threadId as ThreadId });
  };
  const modelLabel = (
    selection: { readonly instanceId: string; readonly model: string },
    environmentId: EnvironmentId | null,
  ) => {
    const entry =
      environmentId === null
        ? undefined
        : props.providersByEnvironment.get(environmentId)?.get(selection.instanceId);
    return resolveSubagentMetadata({
      model: selection.model,
      provider: entry && { driver: entry.driverKind, models: entry.models },
    }).modelLabel;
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
            const active =
              props.activeThread?.environmentId === primaryEnvironmentId &&
              props.activeThread?.threadId === bot.threadId;
            const activity =
              primaryEnvironmentId === null
                ? null
                : activityIndex.forBot(primaryEnvironmentId, bot.id, bot.threadId);
            const helpers = activity?.helpers ?? [];
            const model = effectiveBotModel(bot);
            const label = model === null ? null : modelLabel(model, primaryEnvironmentId);
            const modelDescription =
              label === null
                ? null
                : bot.preferredModel == null
                  ? gt("Uses default ({model})", { model: label })
                  : sameBotModel(bot.preferredModel, model)
                    ? gt("Own model: {model}", { model: label })
                    : gt("Effective model: {model}", { model: label });
            const helperCount =
              helpers.length === 0
                ? null
                : gt(
                    "{count, plural, one {{count} active helper} other {{count} active helpers}}",
                    {
                      count: helpers.length,
                    },
                  );
            const description =
              modelDescription === null
                ? helperCount
                : helperCount === null
                  ? modelDescription
                  : gt("{model}. {helpers}.", { model: modelDescription, helpers: helperCount });
            return (
              <li key={bot.id} data-bot-row={bot.handle}>
                <div
                  className={cn(
                    "group/bot relative flex items-center rounded-lg",
                    active
                      ? "bg-sidebar-row-selected text-sidebar-foreground"
                      : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover",
                  )}
                >
                  <SharedTooltipTrigger
                    label={
                      modelDescription === null
                        ? bot.name
                        : gt("{name}. {model}.", { name: bot.name, model: modelDescription })
                    }
                    render={
                      <button
                        type="button"
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          !bot.main &&
                            "group-hover/bot:pe-8 group-focus-within/bot:pe-8 max-sm:pe-8",
                        )}
                        aria-current={active ? "page" : undefined}
                        aria-label={gt("Chat with {name}", { name: bot.name })}
                        aria-description={description ?? undefined}
                        onClick={() => openBot(bot)}
                      />
                    }
                  >
                    <span className="relative shrink-0">
                      <BotMascot
                        shape={bot.shape}
                        color={bot.color}
                        size={30}
                        working={activity?.working ?? false}
                      />
                      {bot.main ? <MainBotStar /> : null}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 truncate text-sm font-medium">{bot.name}</span>
                        {label === null ? null : (
                          <span className="min-w-0 max-w-[50%] shrink-[4] truncate text-xs text-sidebar-muted-foreground">
                            {label}
                          </span>
                        )}
                      </span>
                      <span className="truncate text-xs text-sidebar-muted-foreground">
                        {botPreview(activity?.ownedThreads ?? [], bot.id) ?? gt("Say hi")}
                      </span>
                    </span>
                  </SharedTooltipTrigger>
                  {bot.main ? null : (
                    <div className="pointer-events-none absolute inset-y-0 end-1 flex items-center opacity-0 group-hover/bot:pointer-events-auto group-hover/bot:opacity-100 group-focus-within/bot:pointer-events-auto group-focus-within/bot:opacity-100 max-sm:pointer-events-auto max-sm:opacity-100">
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
                </div>
                {helpers.length > 0 ? (
                  <div className="ms-5.5 mt-0.5 mb-1.5 border-s border-sidebar-border ps-2 text-xs">
                    <p className="px-2 py-1 text-sidebar-muted-foreground">{helperCount}</p>
                    <ul>
                      {helpers.slice(0, VISIBLE_HELPER_LIMIT).map((helper) => {
                        const ref = helper.threadRef;
                        const selected =
                          ref !== null &&
                          props.activeThread?.environmentId === ref.environmentId &&
                          props.activeThread.threadId === ref.threadId;
                        const status = helper.needsAttention
                          ? gt("Needs attention")
                          : gt("Working", { $context: "thread status" });
                        const title = helper.title ?? gt("Helper");
                        const label = gt("{title}. {status}.", { title, status });
                        const className =
                          "flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1 text-left";
                        return (
                          <li key={helper.key}>
                            <SharedTooltipTrigger
                              label={label}
                              render={
                                ref === null ? (
                                  <span className={className} />
                                ) : (
                                  <button
                                    type="button"
                                    className={cn(
                                      className,
                                      "hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                                      selected && "bg-sidebar-row-selected",
                                    )}
                                    aria-label={label}
                                    aria-current={selected ? "page" : undefined}
                                    onClick={() => props.onOpenThread(ref)}
                                  />
                                )
                              }
                            >
                              <span
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  helper.needsAttention
                                    ? "bg-warning"
                                    : "bg-sidebar-muted-foreground/70",
                                )}
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1 truncate">{title}</span>
                              {ref === null ? <span className="sr-only"> ({status})</span> : null}
                            </SharedTooltipTrigger>
                          </li>
                        );
                      })}
                      {helpers.length > VISIBLE_HELPER_LIMIT ? (
                        <li className="px-2 py-1 text-sidebar-muted-foreground">
                          {gt("+{count} more", { count: helpers.length - VISIBLE_HELPER_LIMIT })}
                        </li>
                      ) : null}
                    </ul>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
