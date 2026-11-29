export interface TokenAdmission {
  readonly used: number;
  readonly cap: number | null;
  readonly adding: number;
}

/** Daily cap from rejects. Null means the bot is not capped. */
export function admitTokens(input: TokenAdmission): { readonly ok: true } | { readonly ok: false } {
  if (input.cap === null) return { ok: true };
  if (input.adding < 0 || input.used < 0) return { ok: false };
  return { ok: input.used + input.adding <= input.cap };
}

/** Sealed bots may call only the allowlist. Empty allowlist means no tools. */
export function sealedAllows(tool: string, allowlist: readonly string[] | null): boolean {
  if (allowlist === null) return true;
  return allowlist.includes(tool);
}
