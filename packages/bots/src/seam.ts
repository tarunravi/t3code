const PERSISTENCE_PREFIX = "apps/server/src/persistence/";

/** Upstream persistence must stay untouched. Bots use their own sqlite file. */
export function persistenceTouched(files: readonly string[]): readonly string[] {
  return files.filter((file) => file.startsWith(PERSISTENCE_PREFIX));
}

const ALLOWED_CONTRACT_LINE =
  /managedByBotId|\bBotId\b|^\+\+\+ |^--- |^@@|^diff |^index |^\\ No newline/;

/**
 * Added contracts lines may only introduce the managedByBotId seam and its BotId type.
 * Context lines and deletions are ignored.
 */
export function contractDiffViolations(diff: string): readonly string[] {
  const violations: string[] = [];
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = / b\/(.+)$/u.exec(line);
      file = match?.[1] ?? "";
      continue;
    }
    if (!file.startsWith("packages/contracts/")) continue;
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const added = line.slice(1);
    const trimmed = added.trim();
    if (
      trimmed === "" ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*")
    ) {
      continue;
    }
    if (!ALLOWED_CONTRACT_LINE.test(added)) violations.push(`${file}: ${added.trim()}`);
  }
  return violations;
}
