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

export interface TurnTokenCounts {
  readonly usedTokens: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

/**
 * Prefer the provider's input and output counts. Without both, use how much
 * `usedTokens` grew since the previous turn on this thread.
 */
export function billableTokens(usage: TurnTokenCounts, previousUsedTokens: number | null): number {
  if (
    usage.inputTokens !== undefined &&
    usage.outputTokens !== undefined &&
    usage.inputTokens >= 0 &&
    usage.outputTokens >= 0
  ) {
    return usage.inputTokens + usage.outputTokens;
  }
  return Math.max(0, usage.usedTokens - (previousUsedTokens ?? 0));
}

/** Sealed bots may call only the allowlist. Empty allowlist means no tools. */
export function sealedAllows(tool: string, allowlist: readonly string[] | null): boolean {
  if (allowlist === null) return true;
  return allowlist.includes(tool);
}
