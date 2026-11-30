import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const persist = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success" as const })));
const providersAtom = vi.hoisted(() => ({ current: null as unknown }));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom.current) as never,
    },
  };
});
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => ({ providerInstances: {} })) as never,
  usePersistEnvironmentProviderInstanceMutation: (() => persist) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), () => ({
  ProviderWizardAuthenticationStep: (({
    instanceId,
    onFinish,
  }: {
    readonly instanceId: string;
    readonly onFinish: () => void;
  }) => (
    <button type="button" onClick={onFinish}>
      Finish signing in to {instanceId}
    </button>
  )) as never,
}));

import { ProviderAccountsSection } from "./ProviderAccountsSection";

const environmentId = EnvironmentId.make("local");
const antigravity = ProviderDriverKind.make("antigravity");
const personal = ProviderInstanceId.make("antigravity");
const work = ProviderInstanceId.make("antigravity_work");

function account(
  instanceId: ProviderInstanceId,
  displayName: string,
  auth: ServerProvider["auth"],
): ServerProvider {
  return {
    instanceId,
    driver: antigravity,
    displayName,
    installed: true,
    enabled: true,
    version: "1.0.0",
    status: "ready",
    auth,
    checkedAt: "2026-11-30T00:00:00.000Z",
    models: [
      { slug: "gemini-4-hydrogen", name: "Gemini Hydrogen", isCustom: false, capabilities: null },
    ],
    skills: [],
    slashCommands: [],
  };
}

const providers = [
  account(personal, "Antigravity", { status: "authenticated", email: "me@gmail.com" }),
  account(work, "Antigravity - Work", { status: "unauthenticated" }),
];

function renderSection(overrides: { readonly readOnly?: boolean } = {}) {
  providersAtom.current = Atom.make<ReadonlyArray<ServerProvider> | null>(providers).pipe(
    Atom.keepAlive,
  );
  const onSelect = vi.fn();
  const onRemove = vi.fn();
  const onRouteChange = vi.fn();
  return {
    onSelect,
    onRemove,
    onRouteChange,
    rendered: render(
      <AppAtomRegistryProvider>
        <ProviderAccountsSection
          environmentId={environmentId}
          environmentLabel="This Mac"
          driver={antigravity}
          providers={providers}
          routes={{}}
          selectedInstanceId={personal}
          readOnly={overrides.readOnly ?? false}
          supportsBilling
          onSelect={onSelect}
          onRemove={onRemove}
          onRouteChange={onRouteChange}
        />
      </AppAtomRegistryProvider>,
    ),
  };
}

describe("ProviderAccountsSection", () => {
  it("lists each account's sign-in, and selects or removes one", async () => {
    const { onSelect, onRemove, rendered } = renderSection();
    await using _screen = await rendered;

    await expect.element(page.getByText("Signed in")).toBeVisible();
    await expect.element(page.getByText("Signed out")).toBeVisible();
    await expect.element(page.getByText("Open the account and sign in.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Selected" })).toBeDisabled();

    await userEvent.click(page.getByRole("button", { name: "Select account" }));
    expect(onSelect).toHaveBeenCalledWith(work);
    await userEvent.click(page.getByRole("button", { name: "Remove Antigravity - Work" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ instanceId: work }));
  });

  it("bills a model from all accounts by default, or from the account picked", async () => {
    const { onRouteChange, rendered } = renderSection();
    await using _screen = await rendered;

    const billedFrom = page.getByRole("combobox", { name: "Billed from for Gemini Hydrogen" });
    await expect.element(billedFrom).toHaveTextContent("All accounts");
    await userEvent.click(billedFrom);
    await userEvent.click(page.getByRole("option", { name: "Antigravity - Work" }));
    expect(onRouteChange).toHaveBeenCalledWith("gemini-4-hydrogen", work);
  });

  it("adds another account, signs it in, then opens it", async () => {
    const { onSelect, rendered } = renderSection();
    await using _screen = await rendered;

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await expect
      .element(page.getByRole("heading", { name: "Add Antigravity account" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Account name" }))
      .toHaveValue("Account 3");
    await userEvent.fill(page.getByRole("textbox", { name: "Account name" }), "Side");
    await userEvent.click(page.getByRole("button", { name: "Continue" }));

    expect(persist).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "antigravity_side",
      instance: { driver: antigravity, enabled: true, displayName: "Antigravity - Side" },
    });
    await userEvent.click(
      page.getByRole("button", { name: "Finish signing in to antigravity_side" }),
    );
    expect(onSelect).toHaveBeenCalledWith("antigravity_side");
  });

  it("offers no add or remove without permission to change providers", async () => {
    const { rendered } = renderSection({ readOnly: true });
    await using _screen = await rendered;

    await expect.element(page.getByText("Signed in")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Add account" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Remove Antigravity - Work" }))
      .not.toBeInTheDocument();
  });
});
