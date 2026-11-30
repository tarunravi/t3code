/**
 * Which threads and projects belong to a bot, for MCP listings. The ids carry the bot's id
 * (`bot-project:<id>`, `bot-main:<id>`, `bot-thread:<id>:<stamp>`), the same rule the web
 * app's `botOwned.ts` hides them by, so an archived bot's chats are still recognised.
 */
import { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as BotStore from "../../../bots/BotStore.ts";

export const McpBotRef = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  name: Schema.String,
});
export type McpBotRef = typeof McpBotRef.Type;

/** `t3_thread_list` and `t3_project_list` take this to keep, drop or keep only bot chats. */
export const BotsFilter = Schema.optional(
  Schema.Literals(["include", "exclude", "only"]).annotate({
    description: "Bot chats: include (default, marked `bot`), exclude, or only.",
  }),
);
export type BotsFilter = "include" | "exclude" | "only" | undefined;

const PREFIXES = ["bot-project:", "bot-main:", "bot-thread:"] as const;

/** The bot id an id of a bot's project or thread carries, else null. */
export const botIdIn = (id: string): string | null => {
  for (const prefix of PREFIXES) {
    if (!id.startsWith(prefix)) continue;
    const botId = id.slice(prefix.length).split(":", 1)[0] ?? "";
    return botId === "" ? null : botId;
  }
  return null;
};

export const botIdOfThread = (thread: {
  readonly id: string;
  readonly projectId: string;
}): string | null => botIdIn(thread.id) ?? botIdIn(thread.projectId);

export const keeps = (filter: BotsFilter, botId: string | null): boolean =>
  filter === "exclude" ? botId === null : filter === "only" ? botId !== null : true;

/**
 * Resolves bot ids to `{ id, handle, name }`, archived bots included. Without a bot store
 * (a server built without bots) an id still marks the bot, with its id as the name.
 */
export const botRefs = Effect.fn("McpBots.botRefs")(function* (ids: Iterable<string | null>) {
  const wanted = new Set([...ids].filter((id): id is string => id !== null));
  const refs = new Map<string, McpBotRef>();
  if (wanted.size === 0) return refs;
  const store = yield* Effect.serviceOption(BotStore.BotStore);
  for (const id of wanted) {
    const bot = Option.isNone(store)
      ? null
      : yield* store.value.get(BotId.make(id)).pipe(Effect.orElseSucceed(() => null));
    refs.set(id, bot === null ? { id, handle: id, name: id } : refRow(bot));
  }
  return refs;
});

export const refRow = (bot: BotStore.StoredBot): McpBotRef => ({
  id: bot.id,
  handle: bot.handle,
  name: bot.name,
});
