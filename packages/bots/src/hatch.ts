const SLUG = /^[a-z0-9][a-z0-9-_]{0,63}$/;

/** Scheduled-task id namespace from R3's BotHatch. The id is the link; no new task column. */
export function hatchRoutineId(botId: string, slug: string): string {
  if (!SLUG.test(slug)) {
    throw new Error("A hatch routine slug must be a short lowercase id.");
  }
  return `hatch:${botId}:${slug}`;
}

export function parseHatchRoutineId(
  taskId: string,
): { readonly botId: string; readonly slug: string } | null {
  const match = /^hatch:([^:]+):([a-z0-9][a-z0-9-_]{0,63})$/u.exec(taskId);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { botId: match[1], slug: match[2] };
}
