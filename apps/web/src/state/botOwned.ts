/**
 * Bots keep their conversations in threads and projects of their own. The
 * Bots section is the only way into them, so lists, pickers and searches leave
 * them out. The ids carry the bot prefixes the server gives them, which also
 * covers a bot thread from before `managedByBotId` existed.
 */
const BOT_PROJECT_PREFIX = "bot-project:";
const BOT_MAIN_THREAD_PREFIX = "bot-main:";

export const isBotProject = (project: { readonly id: string }): boolean =>
  project.id.startsWith(BOT_PROJECT_PREFIX);

export const isBotThread = (thread: {
  readonly id: string;
  readonly projectId: string;
  readonly source: { readonly managedByBotId?: string | undefined };
}): boolean =>
  thread.source.managedByBotId !== undefined ||
  thread.id.startsWith(BOT_MAIN_THREAD_PREFIX) ||
  thread.projectId.startsWith(BOT_PROJECT_PREFIX);
