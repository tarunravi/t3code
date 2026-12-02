import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProjectId,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
  type ServerSettingsPatch,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  config: null as unknown as Atom.Writable<unknown>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  distributionPlan: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  toggleFavorite: vi.fn(),
  mutateProviderInstance: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make<unknown>(null).pipe(Atom.keepAlive);
  state.config = config;
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
    providerCredentialDistributionPlan: "distribution-plan",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
      "distribution-plan": state.distributionPlan,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === state.providerAuthQuery ? state.providerAuth : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((environmentId: string) => {
    state.readEnvironmentIds.push(environmentId);
    return state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  useUpdateEnvironmentModelPreferences: (() => state.updateModelPreferences) as never,
  useToggleEnvironmentModelFavorite: (() => state.toggleFavorite) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device" &&
    (requested === "providers:manage"
      ? state.canManageProviders
      : requested === "settings:write"
        ? state.canWriteSettings
        : requested === "orchestration:read");
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
  useListedProjects: (() => []) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly targetInstanceId?: ProviderInstanceId;
  readonly projectIds?: readonly ProjectId[];
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          {...(options?.targetInstanceId === undefined
            ? {}
            : { targetInstanceId: options.targetInstanceId })}
          {...(options?.projectIds === undefined ? {} : { projectIds: options.projectIds })}
        />
      </div>
    </RegistryContext.Provider>
  );
}

// The section header and the end of the provider list both offer Add provider.

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.providerAuth = null;
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset();
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  state.distributionPlan.mockReset().mockResolvedValue(
    AsyncResult.success({
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      support: "ready",
      supportDetail: null,
      rollbackSupported: false,
      targets: [],
    }),
  );
  await setCapabilities(null);
  await setProviders([]);
}

const setCapabilities = (capabilities: Record<string, boolean> | null) =>
  act(async () =>
    appAtomRegistry.set(
      state.config,
      capabilities === null ? null : { environment: { capabilities } },
    ),
  );

describe("EnvironmentProviderSettings routing", () => {
  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByText("This provider instance is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await userEvent.click(page.getByRole("switch", { name: "Enable Work" }).first());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it("turns every account in a logical group off from its one visible row", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await setProviders([provider(), { ...provider(), instanceId: customId, displayName: "Work" }]);
    await using _screen = await render(panel());

    await userEvent.click(page.getByRole("switch", { name: "Enable Codex" }).first());

    await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));
    expect(state.mutateProviderInstance.mock.calls.map(([mutation]) => mutation)).toEqual([
      {
        operation: "upsert",
        instanceId: codexId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false },
      },
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
    ]);
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("turns every account in a logical group on from its one visible row", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: false },
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          displayName: "Work",
        },
      },
    };
    await setProviders([
      { ...provider(), enabled: false },
      { ...provider(), instanceId: customId, enabled: false, displayName: "Work" },
    ]);
    await using _screen = await render(panel());

    await userEvent.click(page.getByRole("switch", { name: "Enable Codex" }).first());

    await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));
    expect(state.mutateProviderInstance.mock.calls.map(([mutation]) => mutation)).toEqual([
      {
        operation: "upsert",
        instanceId: codexId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: true, displayName: "Work" },
      },
    ]);
  });

  it("writes a project-scoped logical enablement switch to every account in the group", async () => {
    await setup();
    const projectId = ProjectId.make("project-a");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await setCapabilities({ projectProviderInstanceOverrides: true });
    await setProviders([provider(), { ...provider(), instanceId: customId, displayName: "Work" }]);
    await using _screen = await render(panel({ projectIds: [projectId] }));

    await userEvent.click(page.getByRole("switch", { name: "Enable Codex" }).first());

    expect(state.updateSettings).toHaveBeenCalledWith({
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: {
            [codexId]: { enabled: false },
            [customId]: { enabled: false },
          },
        },
      },
    });
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it("enables a non-default account from account management without a whole-map write", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          displayName: "Work",
        },
      },
    };
    await setProviders([
      provider(),
      { ...provider(), instanceId: customId, enabled: false, displayName: "Work" },
    ]);
    await using _screen = await render(panel({ targetInstanceId: customId }));

    await userEvent.click(page.getByRole("switch", { name: "Enable Work account" }));

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: true, displayName: "Work" },
      },
      {},
    );
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "builds a custom model save on the last one before its config echo (replied %s)",
    async (replied) => {
      await setup();
      const first = { slug: "model-a", name: "Original A" };
      const second = { slug: "model-b", name: "Original B" };
      const stored = (customModels: ReadonlyArray<{ slug: string; name: string }>) => ({
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [customId]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
      });
      state.settings = stored([first, second]);
      const replies: Array<() => void> = [];
      state.mutateProviderInstance.mockImplementation(
        () => new Promise((resolve) => replies.push(() => resolve(AsyncResult.success({})))),
      );
      await using screen = await render(panel({ targetInstanceId: customId }));
      const rename = async (slug: string, name: string) => {
        await userEvent.click(screen.getByRole("button", { name: `Edit ${slug}`, exact: true }));
        await userEvent.fill(
          screen.getByRole("textbox", { name: "Display name", exact: true }),
          name,
        );
        await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
      };

      await rename("model-a", "Entered A");
      if (replied) await act(() => replies[0]!());
      await rename("model-b", "Entered B");

      expect(state.mutateProviderInstance.mock.calls[1]?.[0]).toEqual({
        operation: "upsert",
        instanceId: customId,
        instance: {
          driver: ProviderDriverKind.make("codex"),
          config: {
            customModels: [
              { ...first, name: "Entered A" },
              { ...second, name: "Entered B" },
            ],
          },
        },
      });

      // The first save's echo lands after both replied, ahead of the second's.
      await act(() => replies.forEach((reply) => reply()));
      state.settings = stored([{ ...first, name: "Entered A" }, second]);
      await screen.rerender(panel({ targetInstanceId: customId }));
      await rename("model-a", "Again A");
      expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
        { ...first, name: "Again A" },
        { ...second, name: "Entered B" },
      ]);
    },
  );

  it("preserves a failed model draft for retry without including it in another edit", async () => {
    await setup();
    const first = { slug: "model-a", name: "Original A" };
    const second = { slug: "model-b", name: "Original B" };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          config: { customModels: [first, second] },
        },
      },
    };
    state.mutateProviderInstance
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Save failed"))))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Still offline"))));
    await using screen = await render(panel({ targetInstanceId: customId }));
    await screen.getByRole("button", { name: "Edit model-a", exact: true }).click();
    const displayName = screen.getByRole("textbox", { name: "Display name", exact: true });
    await userEvent.fill(displayName, "Entered A");
    const save = screen.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect.element(save).toBeEnabled();
    await expect.element(displayName).toHaveValue("Entered A");
    await save.click();
    await expect.element(save).toBeEnabled();
    expect(state.mutateProviderInstance.mock.calls[1]?.[0].instance.config.customModels).toEqual([
      { ...first, name: "Entered A" },
      second,
    ]);
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.getByRole("button", { name: "Edit model-b", exact: true }).click();
    await userEvent.fill(displayName, "Entered B");
    await save.click();
    await expect.element(displayName).not.toBeInTheDocument();
    expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
      first,
      { ...second, name: "Entered B" },
    ]);
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });

  it("lets a signed-out managed Codex account switch to the existing CLI", async () => {
    await setup();
    const codex = ProviderDriverKind.make("codex");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
    };
    state.providerAuth = {
      instanceId: codexId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [{ id: "chatgpt-profile:work", name: "Work", description: null, type: "agent" }],
    };
    await setProviders([
      {
        ...provider(),
        auth: { status: "unauthenticated" },
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    await expect.element(page.getByRole("button", { name: "Reconnect account" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Distribute sign-in/ }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Use existing CLI" }).element());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: codexId,
        instance: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
      {},
    );
  });
});

describe("EnvironmentProviderSettings managed Codex sign-in distribution", () => {
  const codex = ProviderDriverKind.make("codex");
  const managedSettings = () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [codexId]: {
        driver: codex,
        enabled: true,
        config: { enabled: true, setupMode: "managed" },
      },
    },
  });
  const idleAuth = () => ({
    instanceId: codexId,
    phase: "idle" as const,
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
  });

  it("opens distribution for an authenticated idle managed sign-in", async () => {
    await setup();
    state.settings = managedSettings();
    state.providerAuth = idleAuth();
    await setProviders([
      {
        ...provider(),
        displayName: "Codex",
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const entry = page.getByRole("button", { name: /^Distribute sign-in/ });
    await expect.element(entry).toBeVisible();
    await userEvent.click(entry);

    await expect.element(page.getByText(/Copy the Codex sign-in from Remote device/)).toBeVisible();
    await vi.waitFor(() =>
      expect(state.distributionPlan).toHaveBeenCalledWith({
        environmentId,
        input: { instanceId: codexId },
      }),
    );
  });

  it("does not show the distribution entry point for the existing CLI", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: codex,
          enabled: true,
          config: { enabled: true, setupMode: "existing" },
        },
      },
    };
    state.providerAuth = idleAuth();
    await setProviders([{ ...provider(), setup: { canAuthenticate: false, canInstall: false } }]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    await expect.element(page.getByRole("button", { name: "Select Codex" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Distribute sign-in/ }))
      .not.toBeInTheDocument();
  });

  it("does not show the distribution entry point in read-only settings", async () => {
    await setup();
    state.settings = managedSettings();
    state.providerAuth = idleAuth();
    await setProviders([{ ...provider(), setup: { canAuthenticate: true, canInstall: true } }]);
    await using _screen = await render(panel({ targetInstanceId: codexId, readOnly: true }));

    await expect.element(page.getByRole("button", { name: "Change account" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /^Distribute sign-in/ }))
      .not.toBeInTheDocument();
  });
});

describe("EnvironmentProviderSettings provider list", () => {
  it("selects a provider when its row is clicked near the edge", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel());
    const select = page.getByRole("button", { name: "Select Claude" });
    await expect.element(select).toHaveAttribute("aria-pressed", "false");
    const row = page.elementLocator(select.element().closest('[data-slot="settings-row"]')!);

    await userEvent.click(row, { position: { x: 3, y: 3 } });

    await expect.element(select).toHaveAttribute("aria-pressed", "true");
  });
});

describe("EnvironmentProviderSettings account email", () => {
  it("keeps the real email until the hide blur finishes", async () => {
    await setup();
    const email = "developer@example.com";
    await setProviders([{ ...provider(), auth: { status: "authenticated", email } }]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    // The instance's own email; Codex's Accounts list shows the same account below it.
    const toggle = page.getByRole("button", { name: "Toggle account email visibility" }).first();
    const button = toggle.element() as HTMLButtonElement;

    await act(() => button.click());
    for (const animation of button.getAnimations()) animation.finish();
    await expect.element(toggle).toHaveTextContent(email);

    await act(() => button.click());
    const blur = button
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === "filter",
      )!;
    blur.pause();
    expect(button.textContent).toBe(email);

    await act(() => blur.finish());
    await expect.element(toggle).not.toHaveTextContent(email);
  });
});

describe("EnvironmentProviderSettings instance removal", () => {
  it("resets a configured default instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          config: { binaryPath: "/opt/codex/bin/codex" },
        },
      },
    };
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    const reset = page.getByRole("button", { name: "Reset Codex provider settings to default" });
    await userEvent.click(reset);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(reset);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: codexId,
      }),
    );
  });

  it("warns that resetting an enabled default-off provider turns it off", async () => {
    await setup();
    const antigravityId = ProviderInstanceId.make("antigravity");
    const antigravity = ProviderDriverKind.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityId]: {
          driver: antigravity,
          enabled: true,
          config: { binaryPath: "/opt/antigravity/bin/agy" },
        },
      },
    };
    await setProviders([{ ...provider(), instanceId: antigravityId, driver: antigravity }]);
    await using _screen = await render(panel({ targetInstanceId: antigravityId }));
    await userEvent.click(page.getByRole("button", { name: /^Reset .* provider settings/ }));

    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining("It will also be turned off."),
      {
        variant: "destructive",
      },
    );
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    const remove = page.getByRole("button", { name: `Delete instance ${customId}` });
    await userEvent.click(remove);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
  });
});

describe("EnvironmentProviderSettings account pooling", () => {
  const codex = ProviderDriverKind.make("codex");
  const codexAccounts = [
    { ...provider(), auth: { status: "authenticated" as const } },
    { ...provider(), instanceId: customId, displayName: "ChatGPT - Work" },
  ];
  const withWorkAccount = (extra: Partial<UnifiedSettings> = {}) => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: { [customId]: { driver: codex, enabled: true } },
    ...extra,
  });

  it("opens one provider row, edits its accounts, and hides a model from the shared catalog", async () => {
    await setup();
    await setCapabilities({ modelAccounts: true, accountPools: true });
    state.settings = withWorkAccount();
    await setProviders([
      codexAccounts[0]!,
      {
        ...codexAccounts[1]!,
        models: [{ slug: "work-only", name: "Work only", isCustom: false, capabilities: null }],
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const providerRow = page.getByRole("button", { name: "Select Codex", exact: true });
    await expect.element(providerRow).toHaveAttribute("aria-pressed", "true");
    expect(
      page.getByRole("button", { name: "Select ChatGPT - Work", exact: true }).elements(),
    ).toHaveLength(0);
    await userEvent.click(page.getByRole("switch", { name: "Show Work only in the model picker" }));
    expect(state.updateModelPreferences).toHaveBeenCalledWith({
      setModelsHidden: [{ provider: codexId, model: "work-only", hidden: true }],
    });
    await userEvent.click(page.getByRole("button", { name: "Select account", exact: true }));
    await expect.element(providerRow).toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("button", { name: `Delete instance ${customId}` }))
      .toBeVisible();
  });

  it("shows Models before billing and restores the saved account after a model is re-enabled", async () => {
    await setup();
    await setCapabilities({ modelAccounts: true, accountPools: true });
    state.settings = withWorkAccount({ modelAccounts: { [codex]: { chosen: customId } } });
    state.updateModelPreferences.mockImplementation(async (patch: ServerSettingsPatch) => {
      state.settings = {
        ...state.settings,
        providerModelPreferences:
          applyServerSettingsPatch(state.settings, patch).providerModelPreferences ?? {},
      };
    });
    await setProviders(codexAccounts);
    const options = { targetInstanceId: codexId };
    await using screen = await render(panel(options));

    const models = page.getByRole("heading", { name: "Models", exact: true }).element();
    const billing = page.getByRole("heading", { name: "Billed from" }).element();
    expect(models.compareDocumentPosition(billing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const pickerSwitch = page.getByRole("switch", { name: "Show Chosen in the model picker" });
    const billedFrom = page.getByRole("combobox", { name: "Billed from for Chosen" });
    const pooling = page.getByRole("switch", { name: "Pool Codex accounts" });
    await expect.element(billedFrom).toHaveTextContent("ChatGPT - Work");
    await userEvent.click(pickerSwitch);
    await screen.rerender(panel(options));
    await expect.element(pickerSwitch).not.toBeChecked();
    await expect.element(billedFrom).not.toBeInTheDocument();
    await expect.element(pooling).toBeVisible();
    await expect
      .element(page.getByText("No models are available for this provider."))
      .toBeVisible();

    await userEvent.click(pickerSwitch);
    await screen.rerender(panel(options));
    await expect.element(billedFrom).toHaveTextContent("ChatGPT - Work");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("turns Codex pooling on from its off default", async () => {
    await setup();
    await setCapabilities({ modelAccounts: true, accountPools: true });
    state.settings = withWorkAccount();
    await setProviders(codexAccounts);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const toggle = page.getByRole("switch", { name: "Pool Codex accounts" });
    await expect.element(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(state.updateSettings).toHaveBeenCalledWith({ accountPools: { codex: true } });
  });

  it("shows no pooling or Codex billing on servers that do not know accountPools", async () => {
    await setup();
    await setCapabilities({ modelAccounts: true });
    state.settings = withWorkAccount();
    await setProviders(codexAccounts);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    await expect.element(page.getByRole("button", { name: "Remove ChatGPT - Work" })).toBeVisible();
    await expect.element(page.getByText("Billed from")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("switch", { name: "Pool Codex accounts" }))
      .not.toBeInTheDocument();
  });

  it("clears a removed account's model pins only once the removal is confirmed", async () => {
    await setup();
    await setCapabilities({ modelAccounts: true, accountPools: true });
    state.settings = withWorkAccount({ modelAccounts: { [codex]: { chosen: customId } } });
    await setProviders(codexAccounts);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const remove = page.getByRole("button", { name: "Remove ChatGPT - Work" });
    await userEvent.click(remove);
    await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(state.updateSettings).not.toHaveBeenCalled();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.updateSettings).toHaveBeenCalledWith({
        modelAccounts: { codex: { chosen: null } },
      }),
    );
    expect(state.mutateProviderInstance).toHaveBeenCalledWith({
      operation: "remove",
      instanceId: customId,
    });
  });
});

describe("EnvironmentProviderSettings health check interval", () => {
  it("commits interval drafts on blur and Enter and allows retrying rejected edits", async () => {
    await setup();
    await using _screen = await render(panel());
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{ArrowUp}{ArrowDown}");
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([330, 300]);
    state.updateSettings.mockClear();

    // Replacing 300 with 120 passes through 30, 3, an empty field, 1 and 12.
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    await expect.element(input).toHaveValue("120");
    expect(state.updateSettings).not.toHaveBeenCalled();

    await userEvent.tab();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120]);

    await act(() => state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed?.());
    await expect.element(input).toHaveValue("300");
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    // An Enter that confirms an IME candidate must not commit.
    for (const composition of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      await act(() =>
        input.element().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ...composition,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    }
    expect(state.updateSettings).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120, 120]);

    const rejectPrevious = state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed;
    await userEvent.type(input, "{ArrowUp}");
    await act(() => rejectPrevious?.());
    await expect.element(input).toHaveValue("150");
  });

  it("restores the saved interval when a cleared field loses focus", async () => {
    await setup();
    await using _screen = await render(panel());
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}");
    await userEvent.tab();

    await expect.element(input).toHaveValue("300");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("shows an inline Update now button in the provider status section when a CLI update is available", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));

    const updateButton = page.getByRole("button", { name: "Update now" });
    await expect.element(updateButton).toBeVisible();
    await userEvent.click(updateButton);

    expect(state.updateProvider).toHaveBeenCalledTimes(1);
  });
});
