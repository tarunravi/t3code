import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { wizardAuthView } from "./ProviderWizardAuthenticationStep.logic";

function provider(
  driver: string,
  canAuthenticate: boolean,
  status: ServerProvider["auth"]["status"] = "unknown",
) {
  return {
    driver: ProviderDriverKind.make(driver),
    auth: { status },
    setup: { canAuthenticate, canInstall: false },
  } satisfies Pick<ServerProvider, "driver" | "auth" | "setup">;
}

const idle = { phase: "idle" as const };

describe("wizardAuthView", () => {
  it("offers sign-in for a new Antigravity account, whose auth state never has methods", () => {
    expect(
      wizardAuthView({ provider: provider("antigravity", true), auth: idle, hasQueryError: false }),
    ).toEqual({ kind: "signIn" });
  });

  it("does not offer sign-in when a provider without methods cannot authenticate in the app", () => {
    expect(
      wizardAuthView({
        provider: provider("antigravity", false),
        auth: idle,
        hasQueryError: false,
      }),
    ).toEqual({ kind: "unavailable" });
  });

  it("follows the methods Cursor advertises", () => {
    expect(
      wizardAuthView({
        provider: provider("cursor", true),
        auth: { ...idle, methods: [{ id: "browser" }] },
        hasQueryError: false,
      }),
    ).toEqual({ kind: "signIn" });
  });

  it("waits for an ACP registry agent's advertised methods", () => {
    const acp = provider("acpRegistry", true);
    expect(wizardAuthView({ provider: acp, auth: idle, hasQueryError: false })).toEqual({
      kind: "discovering",
    });
    expect(
      wizardAuthView({
        provider: acp,
        auth: { ...idle, methods: [{ id: "login" }] },
        hasQueryError: false,
      }),
    ).toEqual({ kind: "signIn" });
    expect(
      wizardAuthView({ provider: acp, auth: { ...idle, methods: [] }, hasQueryError: false }),
    ).toEqual({ kind: "unavailable" });
  });

  it("waits while the new instance or its auth state has not loaded yet", () => {
    expect(wizardAuthView({ provider: undefined, auth: idle, hasQueryError: false })).toEqual({
      kind: "discovering",
    });
    expect(
      wizardAuthView({ provider: provider("antigravity", true), auth: null, hasQueryError: false }),
    ).toEqual({ kind: "discovering" });
  });

  it("stops discovering when the auth query fails", () => {
    expect(
      wizardAuthView({ provider: provider("acpRegistry", true), auth: idle, hasQueryError: true }),
    ).toEqual({ kind: "unavailable" });
  });

  it("reports a signed-in account", () => {
    expect(
      wizardAuthView({
        provider: provider("antigravity", true, "authenticated"),
        auth: idle,
        hasQueryError: false,
      }),
    ).toEqual({ kind: "signedIn" });
    expect(
      wizardAuthView({
        provider: provider("antigravity", true),
        auth: { phase: "succeeded" },
        hasQueryError: false,
      }),
    ).toEqual({ kind: "signedIn" });
  });
});
