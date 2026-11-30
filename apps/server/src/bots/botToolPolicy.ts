/**
 * Bot threads delegate only through T3, so helpers show in T3 and follow the
 * Settings → Bots subagent models. Claude Code's own subagent and workflow
 * tools are withheld from them; `Task` is the Agent tool's older name.
 */
export const CLAUDE_NATIVE_DELEGATION_TOOLS = ["Agent", "Task", "Workflow"] as const;

/** The T3 tools a bot thread uses instead: helpers, and other bots. */
export const BOT_T3_DELEGATION_TOOLS = ["delegate_task", "message_bot"] as const;
