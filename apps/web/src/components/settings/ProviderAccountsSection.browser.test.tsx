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

vi.mock(import("./CodexSetupSection"), () => ({
  AddManagedCodexAccountDialog: (({
    onAccountCreated,
    onClose,
  }: {
    readonly onAccountCreated: (instanceId: string, displayName: string) => void;
    readonly onClose: () => void;
  }) => (
    <div role="dialog" aria-label="Managed ChatGPT account">
      <button type="button" onClick={() => onAccountCreated("codex_new", "ChatGPT - New")}>
        Create managed account
      </button>
      <button type="button" onClick={onClose}>
        Close managed dialog
      </button>
    </div>
  )) as never,
}));

import { ProviderAccountsSection } from "./ProviderAccountsSection";

const environmentId = EnvironmentId.make("local");
const antigravity = ProviderDriverKind.make("antigravity");
const codex = ProviderDriverKind.make("codex");
const personal = ProviderInstanceId.make("antigravity");
const work = ProviderInstanceId.make("antigravity_work");

function account(
  instanceId: ProviderInstanceId,
  displayName: string,
  auth: ServerProvider["auth"],
  driver = antigravity,
): ServerProvider {
  return {
    instanceId,
    driver,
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

const codexAccounts = [
  account(ProviderInstanceId.make("codex"), "Codex", { status: "authenticated" }, codex),
  account(
    ProviderInstanceId.make("codex_work"),
    "ChatGPT - Work",
    { status: "authenticated" },
    codex,
  ),
];

function renderSection(
  overrides: {
    readonly readOnly?: boolean;
    readonly driver?: ProviderDriverKind;
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly routes?: Readonly<Record<string, ProviderInstanceId>>;
    readonly pool?: { readonly enabled: boolean } | null;
  } = {},
) {
  const shown = overrides.providers ?? providers;
  providersAtom.current = Atom.make<ReadonlyArray<ServerProvider> | null>(shown).pipe(
    Atom.keepAlive,
  );
  const onSelect = vi.fn();
  const onRemove = vi.fn();
  const onToggleEnabled = vi.fn().mockResolvedValue(true);
  const onRouteChange = vi.fn();
  const onPoolChange = vi.fn();
  return {
    onSelect,
    onRemove,
    onToggleEnabled,
    onRouteChange,
    onPoolChange,
    rendered: render(
      <AppAtomRegistryProvider>
        <ProviderAccountsSection
          environmentId={environmentId}
          environmentLabel="This Mac"
          driver={overrides.driver ?? antigravity}
          providers={shown}
          routes={overrides.routes ?? {}}
          hiddenModels={[]}
          selectedInstanceId={shown[0]!.instanceId}
          readOnly={overrides.readOnly ?? false}
          supportsBilling
          pool={
            overrides.pool === null
              ? null
              : { enabled: overrides.pool?.enabled ?? true, onChange: onPoolChange }
          }
          onSelect={onSelect}
          onRemove={onRemove}
          onToggleEnabled={onToggleEnabled}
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

  it("flags the expired account and lets the user select it to renew sign-in", async () => {
    const expired = {
      ...account(work, "Antigravity Account 2", { status: "authenticated" }),
      usageLimits: {
        checkedAt: "2026-11-30T00:00:00.000Z",
        windows: [],
        unavailable: {
          reason: "probeFailed" as const,
          message:
            "Antigravity's saved sign-in has expired. Start an Antigravity turn to renew it, then refresh limits.",
        },
      },
    };
    const { onSelect, rendered } = renderSection({
      providers: [
        {
          ...providers[0]!,
          usageLimits: {
            ...expired.usageLimits,
            unavailable: { reason: "probeFailed", message: "Could not read Antigravity limits." },
          },
        },
        expired,
      ],
    });
    await using _screen = await rendered;

    const renewal = page.getByText("Sign in again", { exact: true });
    await expect.element(renewal).toBeVisible();
    await expect.element(page.getByText("Signed in", { exact: true })).toBeVisible();
    const expiredRow = page
      .getByText("Antigravity Account 2", { exact: true })
      .element()
      .closest("[data-slot='settings-row']");
    expect(renewal.element().closest("[data-slot='settings-row']")).toBe(expiredRow);
    await userEvent.click(page.getByRole("button", { name: "Select account" }));
    expect(onSelect).toHaveBeenCalledWith(work);
  });

  it("turns one concrete account off without selecting it", async () => {
    const { onToggleEnabled, onSelect, rendered } = renderSection();
    await using _screen = await rendered;

    await userEvent.click(page.getByRole("switch", { name: "Disable Antigravity - Work account" }));

    expect(onToggleEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: work }),
      false,
    );
    expect(onSelect).not.toHaveBeenCalled();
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

  it("turns pooling off, keeping a model set to a specific account", async () => {
    const { onPoolChange, rendered } = renderSection({
      routes: { "gemini-4-hydrogen": work },
      pool: { enabled: false },
    });
    await using _screen = await rendered;

    const toggle = page.getByRole("switch", { name: "Pool Antigravity accounts" });
    await expect.element(toggle).not.toBeChecked();
    await expect
      .element(page.getByText(/a new thread runs on the account picked in the model picker/))
      .toBeVisible();
    await expect
      .element(page.getByRole("combobox", { name: "Billed from for Gemini Hydrogen" }))
      .toHaveTextContent("Antigravity - Work");

    await userEvent.click(toggle);
    expect(onPoolChange).toHaveBeenCalledWith(true);
  });

  it("explains that pooled Codex threads never move to another account", async () => {
    const { onPoolChange, rendered } = renderSection({
      driver: codex,
      providers: codexAccounts,
    });
    await using _screen = await rendered;

    await expect.element(page.getByRole("switch", { name: "Pool Codex accounts" })).toBeChecked();
    await expect
      .element(
        page.getByText(
          /Codex threads stay on their account when it hits a usage limit, because Codex cannot continue a thread on another account/,
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText(/even when its account hits a usage limit/)).toBeVisible();

    await userEvent.click(page.getByRole("switch", { name: "Pool Codex accounts" }));
    expect(onPoolChange).toHaveBeenCalledWith(false);
  });

  it("adds a Codex account through managed setup, then opens it", async () => {
    persist.mockClear();
    const { onSelect, rendered } = renderSection({ driver: codex, providers: codexAccounts });
    await using _screen = await rendered;

    await userEvent.click(page.getByRole("button", { name: "Add account" }));
    await expect
      .element(page.getByRole("dialog", { name: "Managed ChatGPT account" }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Create managed account" }));
    expect(onSelect).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Close managed dialog" }));
    expect(onSelect).toHaveBeenCalledWith("codex_new");
    expect(persist).not.toHaveBeenCalled();
  });

  it("hides the pooling switch on servers that ignore it", async () => {
    const { rendered } = renderSection({ pool: null });
    await using _screen = await rendered;

    await expect.element(page.getByText("Billed from")).toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: "Pool Antigravity accounts" }))
      .not.toBeInTheDocument();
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
