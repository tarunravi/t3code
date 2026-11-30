import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Plus, Star } from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { saveBotSettings, startBotThread, useBotRegistry, type BotCard } from "./botRegistry.ts";
import { selectBot, useBotView } from "./botViewStore.ts";

const ACCENT: Record<BotCard["character"], string> = {
  lumi: "bg-info/15 text-info",
  kai: "bg-warning/15 text-warning",
  custom: "bg-muted text-foreground",
};

/**
 * The row of bots at the top of the sidebar. Picking a bot opens its own
 * thread and narrows the thread list to that bot's threads; "All" shows every
 * thread again. The star marks the parent bot, the one whose avatar is the
 * main VTuber; starring another bot moves it there.
 */
export function BotBar(props: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const bots = useBotRegistry();
  const { selectedBotId } = useBotView();
  if (bots.length === 0) return null;
  const ordered = [...bots].sort((a, b) => Number(b.main) - Number(a.main));
  const selected = bots.find((bot) => bot.id === selectedBotId) ?? null;

  const refFor = (threadId: string | null): ScopedThreadRef | null => {
    if (threadId === null) return null;
    const shell = props.threads.find((thread) => thread.id === threadId);
    return shell === undefined ? null : { environmentId: shell.environmentId, threadId: shell.id };
  };
  const environmentFor = (bot: BotCard) =>
    props.threads.find((thread) => thread.source.managedByBotId === bot.id)?.environmentId ?? null;

  const open = (bot: BotCard) => {
    selectBot(bot.id);
    const ref = refFor(bot.threadId);
    if (ref !== null) props.onOpenThread(ref);
  };

  const newThread = async (bot: BotCard) => {
    const environmentId = environmentFor(bot);
    const threadId = await startBotThread(bot.handle);
    if (threadId === null || environmentId === null) return;
    props.onOpenThread({ environmentId, threadId: threadId as ThreadId });
  };

  return (
    <div className="flex flex-col gap-1.5 px-2 pt-1 pb-2" data-bot-bar>
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-medium text-muted-foreground">{gt("Bots")}</span>
        <div className="flex items-center gap-0.5">
          {selected === null ? null : (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt("New thread with {name}", { name: selected.name })}
              onClick={() => void newThread(selected)}
            >
              <Plus />
            </Button>
          )}
          <Button
            variant={selected === null ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={selected === null}
            onClick={() => selectBot(null)}
          >
            {gt("All")}
          </Button>
        </div>
      </div>
      <div className="flex gap-1.5 overflow-x-auto" role="list">
        {ordered.map((bot) => {
          const active = bot.id === selectedBotId;
          return (
            <div
              key={bot.id}
              role="listitem"
              className={cn(
                "group/bot relative flex w-16 shrink-0 flex-col items-center gap-1 rounded-lg p-1.5",
                active ? "bg-accent" : "hover:bg-accent/60",
              )}
            >
              <button
                type="button"
                className="flex flex-col items-center gap-1 outline-none"
                aria-pressed={active}
                aria-label={gt("Open {name}", { name: bot.name })}
                onClick={() => open(bot)}
              >
                <span
                  className={cn(
                    "flex size-9 items-center justify-center rounded-full text-sm font-semibold",
                    ACCENT[bot.character],
                    active && "ring-2 ring-ring",
                  )}
                >
                  {bot.name.slice(0, 1)}
                </span>
                <span className="max-w-full truncate text-xs text-foreground">{bot.name}</span>
              </button>
              <button
                type="button"
                className={cn(
                  "absolute top-0.5 right-0.5 rounded-full p-0.5",
                  bot.main
                    ? "text-warning"
                    : "text-muted-foreground opacity-0 group-hover/bot:opacity-100 focus-visible:opacity-100",
                )}
                aria-label={
                  bot.main
                    ? gt("{name} is the parent bot", { name: bot.name })
                    : gt("Make {name} the parent bot", { name: bot.name })
                }
                aria-pressed={bot.main}
                disabled={bot.main}
                onClick={() => void saveBotSettings(bot.handle, { main: true })}
              >
                <Star className={cn("size-3", bot.main && "fill-current")} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
