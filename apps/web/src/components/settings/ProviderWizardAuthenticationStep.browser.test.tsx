import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthMethod,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const atoms = vi.hoisted(() => ({ providers: null as unknown, authState: null as unknown }));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => atoms.providers) as never,
      providerAuthState: (() => atoms.authState) as never,
    },
  };
});
vi.mock(import("./ProviderAuthenticationSection"), () => ({
  ProviderAuthenticationSection: (({ instanceId }: { readonly instanceId: string }) => (
    <button type="button">Sign in to {instanceId}</button>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep.logic"), async (original) => ({
  ...(await original()),
  SIGN_IN_DISCOVERY_TIMEOUT_MS: 50,
}));

import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("antigravity_account_2");

function newAccount(driver: string): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    displayName: "Account 2",
    installed: true,
    enabled: true,
    version: "1.0.0",
    status: "warning",
    auth: { status: "unknown" },
    checkedAt: "2026-11-30T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    setup: { canAuthenticate: true, canInstall: false },
  };
}

const idleState: ProviderAuthState = {
  instanceId,
  phase: "idle",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
};

const cursorBrowserMethod: ProviderAuthMethod = {
  id: "browser",
  name: "Sign in with Cursor",
  description: null,
  type: "agent",
};

function renderStep(
  provider: ServerProvider,
  authState: AsyncResult.AsyncResult<ProviderAuthState, never>,
) {
  atoms.providers = Atom.make<ReadonlyArray<ServerProvider> | null>([provider]).pipe(
    Atom.keepAlive,
  );
  atoms.authState = Atom.make(authState).pipe(Atom.keepAlive);
  return render(
    <AppAtomRegistryProvider>
      <ProviderWizardAuthenticationStep
        environmentId={environmentId}
        environmentLabel="This Mac"
        instanceId={instanceId}
        onFinish={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
}

describe("ProviderWizardAuthenticationStep", () => {
  it.each([
    { driver: "antigravity", state: idleState },
    { driver: "cursor", state: { ...idleState, methods: [cursorBrowserMethod] } },
  ])("offers sign-in for a new $driver account", async ({ driver, state }) => {
    await using _screen = await renderStep(newAccount(driver), AsyncResult.success(state));

    await expect
      .element(page.getByRole("button", { name: `Sign in to ${instanceId}` }))
      .toBeVisible();
    await expect.element(page.getByText("Discovering sign-in methods…")).not.toBeInTheDocument();
  });

  it("replaces discovering with an error when the sign-in options never load", async () => {
    await using _screen = await renderStep(
      newAccount("acpRegistry"),
      AsyncResult.initial<ProviderAuthState, never>(true),
    );

    await expect
      .element(page.getByText("Could not load this account's sign-in options.", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("Discovering sign-in methods…")).not.toBeInTheDocument();
  });
});
