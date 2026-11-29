const HANDLE = /(?:^|[\s(])@([a-z0-9][a-z0-9-_]{0,31})\b/gu;

/** Handles named with @, ignoring email addresses. */
export function mentionedHandles(text: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(HANDLE)) {
    const handle = match[1];
    if (handle !== undefined && !found.includes(handle)) found.push(handle);
  }
  return found;
}
