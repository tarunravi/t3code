/** Relative paths R3 accepts, plus AGENTS.md so a provider reading the project root sees the persona. */
const MEMORY_FILE =
  /^(?:IDENTITY\.md|MEMORY\.md|AGENTS\.md|(?:topics|playbooks)\/[a-z0-9][a-z0-9-_]{0,63}\.md)$/;

export type MemoryKind = "identity" | "memory" | "persona" | "topic" | "playbook";

export function memoryKind(relativePath: string): MemoryKind | null {
  if (!MEMORY_FILE.test(relativePath)) return null;
  if (relativePath === "IDENTITY.md") return "identity";
  if (relativePath === "MEMORY.md") return "memory";
  if (relativePath === "AGENTS.md") return "persona";
  if (relativePath.startsWith("topics/")) return "topic";
  return "playbook";
}

export const MEMORY_BYTE_BUDGET = 4_096;

/** Oldest markdown bullets move to the archive. The review text is not written. */
export function tidyMemory(
  markdown: string,
  archive: string,
): {
  readonly memory: string;
  readonly archive: string;
  readonly moved: number;
} {
  const bytes = new TextEncoder().encode(markdown).byteLength;
  if (bytes <= MEMORY_BYTE_BUDGET) return { memory: markdown, archive, moved: 0 };
  const lines = markdown.split("\n");
  const kept: string[] = [];
  const moved: string[] = [];
  let size = 0;
  for (const line of lines) {
    const next = size + new TextEncoder().encode(`${line}\n`).byteLength;
    const bullet = /^[-*] /u.test(line);
    if (bullet && next > MEMORY_BYTE_BUDGET) moved.push(line);
    else {
      kept.push(line);
      size = next;
    }
  }
  if (moved.length === 0) return { memory: markdown, archive, moved: 0 };
  const archived = [archive.trimEnd(), "", ...moved, ""].filter((line, index, all) =>
    index === 0 ? true : all[index - 1] !== "" || line !== "",
  );
  return {
    memory: `${kept.join("\n").trimEnd()}\n`,
    archive: `${archived.join("\n").trimEnd()}\n`,
    moved: moved.length,
  };
}

/** A nightly review proposes an edit. Applying it is a separate, approved write. */
export function nightlyReviewProposal(memory: string): string | null {
  const bullets = memory.split("\n").filter((line) => /^[-*] /u.test(line));
  if (bullets.length < 8) return null;
  return [
    "Nightly memory review (proposal only, not applied):",
    ...bullets.slice(0, 3).map((line) => `- consider archiving ${line}`),
    "Approve before anything is written.",
  ].join("\n");
}
