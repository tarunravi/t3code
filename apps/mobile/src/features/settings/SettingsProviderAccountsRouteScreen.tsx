import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, Var } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  accountPoolDefault,
  AuthProvidersManageScope,
  isAccountPoolEnabled,
  defaultInstanceIdForDriver,
  isManagedSettingPath,
  isManagedDriverAllowed,
  MULTI_ACCOUNT_DRIVERS,
  PROVIDER_DISPLAY_NAMES,
  type ProviderAuthResponse,
  type ProviderDriverKind,
  type ServerProvider,
} from "@t3tools/contracts";
import { providerNeedsSignIn, remainingPercent } from "@t3tools/shared/usageLimits";
import { accountPoolDescriptor, applicableUsageWindows } from "@t3tools/shared/accountPooling";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, useWindowDimensions, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { m } from "../../i18n/messages";

import type { MenuAction } from "@react-native-menu/menu";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { AddClaudeAccount, ClaudeAccount } from "./ClaudeAccounts";
import { CLAUDE_DRIVER } from "./claude-accounts";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { useNowMinuteMs } from "../../lib/clock";
import { modelPreferencesForProvider } from "../../lib/modelOptions";
import {
  accountPoolPatch,
  createProviderAccount,
  accountUsageRemainingPercent,
  providerAccountListEntries,
  providerAccounts,
  toggleProviderAccountEnabled,
} from "./providerAccountGroups";

export function SettingsProviderAccountsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt("Providers")} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          selectedTargets.map((environment) => (
            <SettingsSection key={environment.environmentId} title={environment.label}>
              {!permittedEnvironments.has(environment.environmentId) ? (
                <View className="gap-1 p-4">
                  <Text className="text-base text-foreground">
                    <T>Limited permissions</T>
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {gt(
                      "This session can view {environment}''s providers but can't change their settings.",
                      { environment: environment.label },
                    )}
                  </Text>
                </View>
              ) : null}
              <EnvironmentProviders
                canManage={permittedEnvironments.has(environment.environmentId)}
                environment={environment}
                providers={managedProviders(environment, providersByEnvironment)}
              />
            </SettingsSection>
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentProviders({
  canManage,
  environment,
  providers,
}: {
  readonly environment: SettingsTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canManage: boolean;
}) {
  // Multi-account providers stay visible even when their sign-in is external: the logical
  // account group is also where mobile shows their limits, pooling, and billing pins.
  const accounts = providers.filter(
    (provider) => canManageProvider(provider) || MULTI_ACCOUNT_DRIVERS.has(provider.driver),
  );
  // Claude has no in-app sign-in; each account is its own instance on a signed-in config folder.
  const claudeAccounts = providers.filter(
    (provider) => provider.driver === CLAUDE_DRIVER && !canManageProvider(provider),
  );
  const canAddClaude = isManagedDriverAllowed(
    environment.serverConfig.managedPolicy,
    CLAUDE_DRIVER,
  );
  return (
    <>
      {providerAccountListEntries(accounts).map((entry, index) =>
        entry.type === "single" ? (
          canManage && (
            <ProviderAccount
              key={entry.provider.instanceId}
              environment={environment}
              provider={entry.provider}
              divider={index > 0}
            />
          )
        ) : (
          <MultiAccountProviderGroup
            key={entry.driver}
            canManage={canManage}
            environment={environment}
            driver={entry.driver}
            providers={entry.providers}
            divider={index > 0}
          />
        ),
      )}
      {canManage && accounts.length === 0 ? (
        <Text className="p-4 text-foreground-muted">
          <T>Configure a provider with in-app sign-in in web or desktop Settings.</T>
        </Text>
      ) : null}
      {canManage &&
        claudeAccounts.map((provider) => (
          <ClaudeAccount key={provider.instanceId} environment={environment} provider={provider} />
        ))}
      {canManage && canAddClaude ? <AddClaudeAccount environment={environment} /> : null}
    </>
  );
}

/** Providers the environment's managed policy allows; the rest cannot run or sign in. */
function managedProviders(
  environment: SettingsTarget,
  providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>,
) {
  return (providersByEnvironment.get(environment.environmentId) ?? []).filter((provider) =>
    isManagedDriverAllowed(environment.serverConfig.managedPolicy, provider.driver),
  );
}

function canManageProvider(provider: ServerProvider) {
  return Boolean(
    provider.setup?.canAuthenticate || (provider.driver === "acpRegistry" && provider.installed),
  );
}

function MultiAccountProviderGroup({
  canManage,
  environment,
  driver,
  providers,
  divider,
}: {
  readonly environment: SettingsTarget;
  readonly driver: ProviderDriverKind;
  readonly canManage: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly divider: boolean;
}) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const settings = environment.serverConfig.settings;
  const capabilities = environment.serverConfig.environment.capabilities;
  const supportsModelAccounts = capabilities.modelAccounts === true;
  // Older servers drop accountPools: they always pool Cursor/Antigravity and never route Codex.
  const supportsAccountPools = capabilities.accountPools === true;
  const supportsBilling =
    supportsModelAccounts && (supportsAccountPools || accountPoolDefault(driver));
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "provider account settings update",
    reportFailure: true,
  });
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const now = useNowMinuteMs();
  const policy = environment.serverConfig.managedPolicy;
  const canEdit = canWriteSettings && canManage;
  const routes = settings.modelAccounts?.[driver] ?? {};
  const { hiddenModels } = modelPreferencesForProvider(
    { providers, settings },
    {
      driver,
      instanceId: defaultInstanceIdForDriver(driver),
    },
  );
  const { accounts, billable, models, hasReportedModels } = providerAccounts(
    driver,
    providers,
    routes,
    hiddenModels,
  );
  const labels = new Map(accounts.map((account) => [account.instanceId, account.label]));
  const driverLabel = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
  const pooled = isAccountPoolEnabled(settings, driver);
  const failsOver = accountPoolDescriptor(driver)?.automaticFailover === true;
  const allAccounts = gt("All accounts", { $context: "a model bills from any account" });
  const accountCount = gt("{count, plural, one {{count} account} other {{count} accounts}}", {
    count: providers.length,
  });
  const poolingDescription = failsOver
    ? gt(
        "New threads use the account with the most measured headroom and can move when that account hits a usage limit. Models pinned to an account stay there.",
      )
    : gt(
        "New threads use the account with the most measured headroom. Threads stay on their account when it hits a usage limit, and models pinned to an account stay there.",
      );
  const billingDescription = !pooled
    ? gt(
        "With All accounts, a new thread runs on the account picked in the model picker. A specific account always runs the model.",
      )
    : failsOver
      ? gt(
          "With All accounts, a new thread starts on the account with the most headroom and can move when that account hits a usage limit. A specific account always runs the model.",
        )
      : gt(
          "With All accounts, a new thread starts on the account with the most headroom and stays there, even when that account hits a usage limit. A specific account always runs the model.",
        );

  const create = async () => {
    if (!canEdit || !name.trim() || pending.current) return;
    const mutation = createProviderAccount(
      driver,
      driverLabel,
      name,
      new Set([
        ...Object.keys(settings.providerInstances),
        ...providers.map((provider) => provider.instanceId),
        defaultInstanceIdForDriver(driver),
      ]),
    );
    if (isManagedSettingPath(policy, `providerInstances.${mutation.instanceId}`)) return;
    pending.current = true;
    setBusy(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: {}, providerInstanceMutation: mutation },
    });
    pending.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      setAdding(false);
      setName("");
    }
  };
  const remove = (provider: ServerProvider) => {
    const id = provider.instanceId;
    const reset = id === defaultInstanceIdForDriver(driver);
    Dialog.alert(
      reset
        ? gt("Reset the {provider} provider to its defaults?", { provider: driverLabel })
        : gt("Remove {account}?", { account: labels.get(id) ?? id }),
      undefined,
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: reset ? gt("Reset") : gt("Remove"),
          style: "destructive",
          onPress: () => {
            const cleared = Object.fromEntries(
              Object.entries(routes)
                .filter(([, target]) => target === id)
                .map(([model]) => [model, null]),
            );
            void updateSettings({
              environmentId,
              input: {
                providerInstanceMutation: { operation: "remove", instanceId: id },
                patch: Object.keys(cleared).length ? { modelAccounts: { [driver]: cleared } } : {},
              },
            });
          },
        },
      ],
    );
  };

  const writePool = (enabled: boolean) => {
    void updateSettings({
      environmentId,
      input: { patch: { accountPools: accountPoolPatch(driver, enabled) } },
    });
  };
  const writeAccountEnabled = (provider: ServerProvider, enabled: boolean) => {
    const id = provider.instanceId;
    if (!canEdit || isManagedSettingPath(policy, `providerInstances.${id}`)) return;
    void updateSettings({
      environmentId,
      input: {
        patch: {},
        providerInstanceMutation: toggleProviderAccountEnabled(
          driver,
          id,
          enabled,
          settings.providerInstances[id],
        ),
      },
    });
  };
  const writeRoute = (
    model: string,
    instanceId: (typeof billable)[number]["instanceId"] | null,
  ) => {
    void updateSettings({
      environmentId,
      input: { patch: { modelAccounts: { [driver]: { [model]: instanceId } } } },
    });
  };
  const groupSummary =
    providers.length > 1 && (supportsAccountPools || accountPoolDefault(driver))
      ? `${accountCount} · ${gt("Pool accounts")}: ${
          pooled
            ? gt("On", { $context: "setting enabled" })
            : gt("Off", { $context: "setting disabled" })
        }`
      : accountCount;

  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="flex-row items-center gap-3 px-4 py-3"
      >
        <ProviderIcon provider={driver} size={22} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" className="text-foreground">
            {driverLabel}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {groupSummary}
          </Text>
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={15}
          tintColorClassName="accent-icon"
        />
      </Pressable>
      {expanded ? (
        <>
          <View className="border-t border-border-subtle">
            {supportsAccountPools ? (
              <SettingsSwitchRow
                leading={<ProviderIcon provider={driver} size={22} />}
                label={gt("Pool accounts")}
                subtitle={poolingDescription}
                value={pooled}
                disabled={!canEdit || isManagedSettingPath(policy, `accountPools.${driver}`)}
                onValueChange={writePool}
              />
            ) : (
              <ListRowLayout
                leading={<ProviderIcon provider={driver} size={22} />}
                label={gt("Pool accounts")}
                description={poolingDescription}
                detail={
                  pooled
                    ? gt("On", { $context: "setting enabled" })
                    : gt("Off", { $context: "setting disabled" })
                }
              />
            )}
          </View>
          {providers.map((provider) => {
            const id = provider.instanceId;
            const windows = !provider.usageLimits?.unavailable
              ? applicableUsageWindows(provider, now)
              : [];
            const label = labels.get(id) ?? id;
            const accountManaged = isManagedSettingPath(policy, `providerInstances.${id}`);
            return (
              <View key={id} className="border-t border-border-subtle">
                {canManage ? (
                  <ProviderAccount
                    environment={environment}
                    provider={provider}
                    name={label}
                    divider={false}
                  />
                ) : (
                  <ListRowLayout
                    label={label}
                    description={provider.enabled ? undefined : gt("Turned off")}
                  />
                )}
                <View className="gap-1 px-4 pb-3">
                  {windows.length ? (
                    windows.map((window) => (
                      <Text key={window.id} textRole="footnote" className="text-foreground-muted">
                        {gt("{window} · {remaining}% left", {
                          window: window.label,
                          remaining: remainingPercent(window),
                        })}
                        {window.resetsAt
                          ? ` · ${gt("Reset {time}", { time: new Date(window.resetsAt).toLocaleString() })}`
                          : ""}
                      </Text>
                    ))
                  ) : (
                    <Text textRole="footnote" className="text-foreground-muted">
                      {provider.usageLimits?.unavailable?.message ?? gt("No limits reported.")}
                    </Text>
                  )}
                </View>
                {canEdit && !accountManaged ? (
                  <SettingsSwitchRow
                    label={gt("Enabled")}
                    value={provider.enabled}
                    onValueChange={(enabled) => writeAccountEnabled(provider, enabled)}
                  />
                ) : null}
                {canEdit && settings.providerInstances[id] && !accountManaged ? (
                  <SettingsActionRow
                    icon="trash"
                    label={
                      id === defaultInstanceIdForDriver(driver)
                        ? gt("Reset")
                        : gt("Remove {name}", { name: label })
                    }
                    onPress={() => remove(provider)}
                  />
                ) : null}
              </View>
            );
          })}
          {canEdit && !isManagedSettingPath(policy, "providerInstances") ? (
            adding ? (
              <View className="gap-2 border-t border-border-subtle p-4">
                <TextInput
                  accessibilityLabel={gt("Account name")}
                  placeholder={gt("Account name")}
                  value={name}
                  onChangeText={setName}
                  editable={!busy}
                  className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
                />
                <SettingsActionRow
                  icon="plus"
                  label={gt("Add {provider} account", { provider: driverLabel })}
                  disabled={busy || !name.trim()}
                  onPress={() => void create()}
                />
                <SettingsActionRow
                  icon="xmark"
                  label={gt("Cancel")}
                  disabled={busy}
                  onPress={() => {
                    setAdding(false);
                    setName("");
                  }}
                />
              </View>
            ) : (
              <SettingsActionRow
                icon="plus"
                label={gt("Add {provider} account", { provider: driverLabel })}
                onPress={() => setAdding(true)}
              />
            )
          ) : null}
          {supportsBilling ? (
            <>
              <View className="gap-1 border-t border-border-subtle px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Billed from</T>
                </Text>
                <Text textRole="footnote" className="text-foreground-muted">
                  {billingDescription}
                </Text>
              </View>
              {billable.length < 2 && !models.some((model) => Object.hasOwn(routes, model.slug)) ? (
                <View className="border-t border-border-subtle">
                  <ListRowLayout
                    label={gt("{provider} accounts", { provider: driverLabel })}
                    description={gt("Add another account to spread models across accounts.")}
                  />
                </View>
              ) : models.length === 0 ? (
                <View className="border-t border-border-subtle">
                  <ListRowLayout
                    label={hasReportedModels ? gt("No models available") : gt("No models yet")}
                    description={
                      hasReportedModels
                        ? undefined
                        : gt("Sign in and refresh the accounts to list their models here.")
                    }
                  />
                </View>
              ) : (
                models.map((model) => {
                  const selectedLabel = model.instanceId
                    ? (labels.get(model.instanceId) ?? model.instanceId)
                    : allAccounts;
                  const actions: MenuAction[] = [
                    {
                      id: "all",
                      title: allAccounts,
                      state: model.instanceId === null ? "on" : "off",
                      attributes: { disabled: !canEdit },
                    },
                    ...model.accounts.map((account) => ({
                      id: `account:${account.instanceId}`,
                      title: account.label,
                      ...(account.compatible === false
                        ? {
                            subtitle: gt("Unavailable", {
                              $context: "account cannot run this model",
                            }),
                          }
                        : {}),
                      state:
                        model.instanceId === account.instanceId
                          ? ("on" as const)
                          : ("off" as const),
                      attributes: { disabled: account.compatible === false || !canEdit },
                    })),
                  ];
                  const choose = (id: string) => {
                    if (id === "all") {
                      writeRoute(model.slug, null);
                      return;
                    }
                    const account = model.accounts.find(
                      (candidate) => `account:${candidate.instanceId}` === id,
                    );
                    if (account && account.compatible !== false) {
                      writeRoute(model.slug, account.instanceId);
                    }
                  };
                  return (
                    <View key={model.slug} className="border-t border-border-subtle">
                      <ListRowLayout
                        label={model.name}
                        accessory={
                          canEdit &&
                          !isManagedSettingPath(policy, `modelAccounts.${driver}.${model.slug}`) ? (
                            <Menu
                              accessible
                              accessibilityRole="button"
                              accessibilityLabel={gt("Billed from for {model}", {
                                model: model.name,
                              })}
                              title={model.name}
                              actions={actions}
                              onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
                            >
                              <ControlPill
                                variant="pill"
                                label={selectedLabel}
                                accessibilityLabel={gt("Billed from for {model}", {
                                  model: model.name,
                                })}
                              />
                            </Menu>
                          ) : (
                            <ControlPill
                              variant="pill"
                              label={selectedLabel}
                              accessibilityLabel={gt("Billed from for {model}", {
                                model: model.name,
                              })}
                              disabled
                            />
                          )
                        }
                      />
                    </View>
                  );
                })
              )}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ProviderAccount({
  name: accountName,
  environment,
  provider,
  divider,
}: {
  readonly environment: SettingsTarget;
  readonly provider: ServerProvider;
  readonly name?: string;
  readonly divider: boolean;
}) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const instanceId = provider.instanceId;
  const target = { environmentId, input: { instanceId } };
  const auth = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const options = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, options);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, options);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, options);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, options);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, options);
  const removeMethod = useAtomCommand(serverEnvironment.removeProviderAuthMethod, options);
  const canRemoveMethod = useAtomValue(
    serverEnvironment.removeProviderAuthMethod.permissionAtom(environmentId),
  );
  const nowMs = useNowMinuteMs();
  // Matches ListRowLayout: large text stacks the action below instead of squeezing the status.
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const state = auth.data;
  const interaction = state?.interaction;
  const draftId = `${state?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const active =
    state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
  const needsSignIn = providerNeedsSignIn(provider);
  const signedIn =
    !needsSignIn &&
    (provider.auth.status === "authenticated" ||
      (provider.auth.status === "unknown" && state?.phase === "succeeded"));
  const isDiscovering =
    provider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !auth.error &&
    state?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false ||
      (provider.driver === "acpRegistry" && state?.methods?.length === 0));
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : state?.authorizationUrl;
  const disabled = pending || auth.error !== null || isDiscovering;
  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await command();
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt("Could not update provider sign-in."),
      );
    }
    return false;
  }
  function send(response: ProviderAuthResponse) {
    if (!state?.flowId || !interaction) return Promise.resolve(false);
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: state.flowId!, interactionId: interaction.id, response },
      }),
    );
  }
  function field(name: string, label: string, secret: boolean) {
    return (
      <TextInput
        accessibilityLabel={label}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder={label}
        secureTextEntry={secret}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!disabled}
        maxLength={secret && interaction?.type === "terminal" ? 4_095 : 16_384}
        value={values[name] ?? ""}
        onChangeText={(value) => setDraft({ id: draftId, values: { ...values, [name]: value } })}
      />
    );
  }
  const name = accountName ?? provider.displayName ?? provider.driver;
  const email = signedIn && !active && provider.enabled ? provider.auth.email?.trim() : undefined;
  const methods = state?.methods ?? [];
  // The status line says why a provider that is missing or turned off can't sign in.
  const canSignIn =
    !active &&
    !needsExternalSetup &&
    provider.setup?.canAuthenticate !== false &&
    provider.enabled &&
    provider.installed;
  const signInDisabled = disabled || state === null;
  const canSignOut =
    !active && signedIn && (provider.auth.canLogout ?? provider.setup?.canAuthenticate);
  const showCallback =
    Boolean(url) && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction);
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const status =
    active || (!needsSignIn && (state?.phase === "failed" || state?.phase === "cancelled"))
      ? state.message
      : needsSignIn
        ? gt("Your saved sign-in has expired.")
        : !provider.enabled
          ? gt("Turned off")
          : signedIn
            ? gt("Signed in")
            : isDiscovering
              ? gt("Discovering sign-in methods…")
              : needsExternalSetup
                ? gt("No in-app sign-in advertised. Follow the provider's docs to finish setup.")
                : !provider.installed
                  ? gt("Not installed")
                  : usesCredentials
                    ? gt("Connect to load models")
                    : gt("Not signed in");
  const usageRemaining = accountUsageRemainingPercent(provider, nowMs);
  const statusWithUsage =
    signedIn && !active && provider.enabled && usageRemaining !== null && status
      ? gt("{status} · {remaining}% left", { status, remaining: usageRemaining })
      : status;
  // A provider with several sign-in methods picks one from a menu on the same control.
  const methodActions: MenuAction[] = methods.map((method) => ({
    id: `method:${method.id}`,
    title: method.name,
  }));
  const removableMethods = methods.filter((method) => method.canRemove);
  const removeActions: MenuAction[] = removableMethods.length
    ? [
        {
          id: "remove",
          title: gt("Remove incomplete connection"),
          attributes: { disabled: disabled || active || !canRemoveMethod },
          subactions: removableMethods.map((method) => ({
            id: `remove:${method.id}`,
            title: method.name,
            attributes: { destructive: true, disabled: disabled || active || !canRemoveMethod },
          })),
        },
      ]
    : [];
  function startSignIn(methodId?: string) {
    void run(() => start(methodId ? { environmentId, input: { instanceId, methodId } } : target));
  }
  function signOut() {
    Dialog.alert(
      gt("Sign out?"),
      gt(
        "Running threads sharing this sign-in on {environment} will stop. Thread history is kept.",
        { environment: environment.label },
      ),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Sign out"),
          style: "destructive",
          onPress: () => {
            void run(() => logout(target));
          },
        },
      ],
    );
  }
  function onMenuAction(id: string) {
    if (id === "signOut") signOut();
    // iOS keeps a disabled submenu's children selectable, so sign-in guards here too.
    else if (signInDisabled) return;
    else if (id.startsWith("remove:")) {
      if (active || !canRemoveMethod) return;
      const methodId = id.slice("remove:".length);
      if (!removableMethods.some((method) => method.id === methodId)) return;
      void run(() => removeMethod({ environmentId, input: { instanceId, methodId } }));
    } else if (id.startsWith("method:")) startSignIn(id.slice("method:".length));
    else if (id === "change") startSignIn();
  }
  const accountActions: MenuAction[] = [
    ...removeActions,
    ...(canSignIn
      ? [
          {
            id: "change",
            title: gt("Change account"),
            image: "person.crop.circle",
            attributes: { disabled: signInDisabled },
            ...(methodActions.length > 1
              ? {
                  subactions: methodActions.map((action) => ({
                    ...action,
                    attributes: { disabled: signInDisabled },
                  })),
                }
              : {}),
          },
        ]
      : []),
    ...(canSignOut
      ? [
          {
            id: "signOut",
            title: gt("Sign out"),
            image: "rectangle.portrait.and.arrow.right",
            attributes: { destructive: true, disabled: disabled || state === null },
          },
        ]
      : []),
  ];
  const trailing = pending ? (
    <View className="h-11 w-11 items-center justify-center">
      <AppActivityIndicator colorClassName="accent-icon" />
    </View>
  ) : needsExternalSetup && provider.setup?.documentationUrl ? (
    <ControlPill
      variant="pill"
      label={gt("Docs")}
      onPress={() => {
        void tryOpenExternalUrl(provider.setup!.documentationUrl!).then((opened) => {
          if (!opened) setError(gt("Could not open the provider docs."));
        });
      }}
    />
  ) : active && state?.flowId ? (
    <ControlPill
      variant="pill"
      label={gt("Cancel")}
      accessibilityLabel={gt("Cancel {provider} sign-in", { provider: name })}
      disabled={disabled}
      onPress={() => {
        void run(() => cancel({ environmentId, input: { instanceId, flowId: state.flowId! } }));
      }}
    />
  ) : signedIn && !active && accountActions.length > 0 ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt("{provider} account options", { provider: name })}
      title={name}
      actions={accountActions}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill
        icon="ellipsis"
        accessibilityLabel={gt("{provider} account options", { provider: name })}
      />
    </Menu>
  ) : canSignIn && !signedIn && methodActions.length > 1 && !signInDisabled ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt("Sign in to {provider}", { provider: name })}
      title={gt("Sign in with")}
      actions={[...methodActions, ...removeActions]}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill
        variant="primary"
        label={needsSignIn ? gt("Sign in again") : gt("Sign in")}
        accessibilityLabel={gt("Sign in to {provider}", { provider: name })}
      />
    </Menu>
  ) : canSignIn && !signedIn ? (
    <ControlPill
      variant="primary"
      label={needsSignIn ? gt("Sign in again") : usesCredentials ? gt("Connect") : gt("Sign in")}
      accessibilityLabel={
        usesCredentials
          ? gt("Connect to {provider}", { provider: name })
          : gt("Sign in to {provider}", { provider: name })
      }
      disabled={signInDisabled}
      onPress={() => startSignIn()}
    />
  ) : null;
  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <View
        className={
          stacked
            ? "min-h-16 items-start gap-3 px-4 py-3"
            : "min-h-16 flex-row items-center gap-3 px-4 py-3"
        }
      >
        <ProviderAccountSummary key={email} name={name} status={statusWithUsage} email={email} />
        {trailing}
      </View>
      {signedIn && !active ? (
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={gt("Distribute sign-in")}
            description={gt(
              "Provider sign-in distribution is available in web or desktop Settings where supported.",
            )}
          />
        </View>
      ) : null}
      {interaction?.type === "deviceCode" ||
      interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      showCallback ||
      error ||
      auth.error ? (
        <View className="gap-2 px-4 pb-3">
          {interaction?.type === "deviceCode" ? (
            <Text selectable className="text-foreground">
              <T>
                Enter code <Var>{interaction.userCode}</Var> on the sign-in page.
              </T>
            </Text>
          ) : null}
          {interaction?.type === "terminal" ? (
            <>
              <ScrollView className="max-h-64" nestedScrollEnabled>
                <Text selectable className="font-mono text-sm text-foreground">
                  {interaction.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")}
                </Text>
              </ScrollView>
              {field("input", gt("Terminal response"), true)}
              <SettingsActionRow
                icon="arrow.up"
                label={gt("Send response")}
                disabled={disabled}
                onPress={() => {
                  void send({ type: "terminal", data: `${values.input ?? ""}\r` }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {interaction?.type === "credentials" ? (
            <>
              {interaction.fields.map((entry) => (
                <View key={entry.name}>{field(entry.name, entry.label, entry.secret)}</View>
              ))}
              <SettingsActionRow
                icon="person.crop.circle"
                label={gt("Connect")}
                disabled={disabled}
                onPress={() => {
                  void send({ type: "credentials", values }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {showCallback ? (
            <>
              {field("callback", gt("Final localhost URL"), false)}
              <SettingsActionRow
                icon="arrow.right"
                label={gt("Continue")}
                disabled={disabled || !values.callback?.trim()}
                onPress={() => {
                  if (!state?.flowId) return;
                  void run(() =>
                    complete({
                      environmentId,
                      input: { instanceId, flowId: state.flowId!, callbackUrl: values.callback! },
                    }),
                  ).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {error || auth.error ? (
            <Text accessibilityRole="alert" className="text-danger-foreground">
              {error ?? auth.error}
            </Text>
          ) : null}
        </View>
      ) : null}
      {url ? (
        <SettingsActionRow
          icon="globe"
          label={gt("Open sign-in page")}
          disabled={disabled}
          onPress={() => {
            void (async () => {
              if (
                interaction?.type === "browser" &&
                interaction.requiresConsent &&
                !(await send({ type: "browser", action: "accept" }))
              )
                return;
              if (!(await tryOpenExternalUrl(url, "provider-auth")))
                setError(gt("Could not open the sign-in page."));
            })().catch(() => setError(gt("Could not open the sign-in page.")));
          }}
        />
      ) : null}
    </View>
  );
}

function ProviderAccountSummary({
  name,
  status,
  email,
}: {
  readonly name: string;
  readonly status: string | null | undefined;
  readonly email: string | undefined;
}) {
  const gt = useGT();
  const [revealed, setRevealed] = useState(false);
  const content = (
    <>
      <Text textRole="body" className="text-foreground" numberOfLines={1}>
        {name}
      </Text>
      <Text accessibilityLiveRegion="polite" textRole="footnote" className="text-foreground-muted">
        {email ? `${status} · ${revealed ? email : "••••••@••••••"}` : status}
      </Text>
    </>
  );
  if (!email) {
    return (
      <View
        accessible
        accessibilityLabel={[name, status].filter(Boolean).join(", ")}
        className="min-w-0 shrink grow gap-0.5"
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, status, revealed ? email : null].filter(Boolean).join(", ")}
      accessibilityHint={revealed ? gt("Hides the account email") : gt("Reveals the account email")}
      onPress={() => setRevealed((value) => !value)}
      className="min-w-0 shrink grow gap-0.5"
    >
      {content}
    </Pressable>
  );
}
