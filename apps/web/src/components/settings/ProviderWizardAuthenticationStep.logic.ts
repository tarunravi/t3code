import type { ProviderAuthState, ServerProvider } from "@t3tools/contracts";

/**
 * Longer than the server's 30-second ACP method discovery, so its own error normally arrives
 * first; this only catches a query that never answers.
 */
export const SIGN_IN_DISCOVERY_TIMEOUT_MS: number = 45_000;

export type WizardAuthView =
  | { readonly kind: "signedIn" }
  | { readonly kind: "signIn" }
  | { readonly kind: "discovering" }
  | { readonly kind: "unavailable" };

/**
 * Drivers built on the shared auth flow (ACP registry agents, Cursor) advertise sign-in methods
 * in the auth state, and ACP agents discover them asynchronously. Antigravity never sends
 * `methods`, so without them a non-ACP provider's `setup.canAuthenticate` decides; waiting for
 * `methods` there would never end.
 */
export function wizardAuthView(input: {
  readonly provider: Pick<ServerProvider, "driver" | "auth" | "setup"> | undefined;
  readonly auth:
    | { readonly phase: ProviderAuthState["phase"]; readonly methods?: ReadonlyArray<unknown> }
    | null
    | undefined;
  readonly hasQueryError: boolean;
}): WizardAuthView {
  const { provider, auth } = input;
  if (
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded")
  ) {
    return { kind: "signedIn" };
  }
  if (input.hasQueryError) return { kind: "unavailable" };
  // A just-created instance can reach the auth query before the provider list lists it.
  if (provider === undefined || auth == null) return { kind: "discovering" };
  if (auth.methods !== undefined) {
    return auth.methods.length > 0 ? { kind: "signIn" } : { kind: "unavailable" };
  }
  if (provider.driver === "acpRegistry") return { kind: "discovering" };
  return provider.setup?.canAuthenticate ? { kind: "signIn" } : { kind: "unavailable" };
}
