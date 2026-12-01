import type {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { accountPoolDescriptor } from "@t3tools/shared/accountPooling";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { AddProviderAccountDialog } from "./AddProviderAccountDialog";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { providerAccounts, type ProviderAccount } from "./ProviderAccounts.logic";
import { providerClients } from "./providerDriverMeta";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow, SettingsSection } from "./settingsLayout";

// Instance ids are never empty, so this cannot name an account.
const ALL_ACCOUNTS = "";

function AccountStatus({ account }: { readonly account: ProviderAccount }) {
  const gt = useGT();
  if (!account.enabled) {
    return <Badge variant="outline">{gt("Off", { $context: "provider account status" })}</Badge>;
  }
  switch (account.authStatus) {
    case "expired":
      return <Badge variant="warning">{gt("Sign in again")}</Badge>;
    case "authenticated":
      return <Badge variant="success">{gt("Signed in")}</Badge>;
    case "unauthenticated":
      return <Badge variant="warning">{gt("Signed out")}</Badge>;
    default:
      return <Badge variant="secondary">{gt("Checking")}</Badge>;
  }
}

/**
 * The accounts of a multi-account driver, one per instance, and which account bills each model.
 * Shown on every account's page so another account is always one click away.
 */
export function ProviderAccountsSection({
  environmentId,
  environmentLabel,
  driver,
  providers,
  routes,
  hiddenModels,
  selectedInstanceId,
  readOnly,
  supportsBilling,
  pool,
  onSelect,
  onRemove,
  onToggleEnabled,
  onRouteChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly driver: ProviderDriverKind;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly routes: Readonly<Record<string, ProviderInstanceId>>;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly readOnly: boolean;
  /** Older servers ignore model pins and never pool accounts. */
  readonly supportsBilling: boolean;
  /** Whether the driver's accounts pool; null on servers that always pool with their defaults. */
  readonly pool: {
    readonly enabled: boolean;
    readonly onChange: (enabled: boolean) => void;
  } | null;
  readonly onSelect: (instanceId: ProviderInstanceId) => void;
  readonly onRemove: (account: ProviderAccount) => void;
  readonly onToggleEnabled: (account: ProviderAccount, enabled: boolean) => Promise<boolean>;
  readonly onRouteChange: (model: string, instanceId: ProviderInstanceId | null) => void;
}) {
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const [createdCodexAccount, setCreatedCodexAccount] = useState<ProviderInstanceId | null>(null);
  const { accounts, billable, models, hasReportedModels } = providerAccounts(
    driver,
    providers,
    routes,
    new Set(hiddenModels),
  );
  const labels = new Map(accounts.map((account) => [account.instanceId, account.label]));
  const driverLabel = providerClients.get(driver)?.label ?? driver;
  const allAccounts = gt("All accounts", { $context: "a model bills from any account" });
  const failsOver = accountPoolDescriptor(driver)?.automaticFailover === true;
  const pooled = pool?.enabled ?? true;
  // Opening the new account remounts this section, so it waits until the dialog closes.
  const finishAdding = (created: ProviderInstanceId | null) => {
    setAdding(false);
    setCreatedCodexAccount(null);
    if (created !== null) onSelect(created);
  };
  return (
    <>
      <SettingsSection
        title={gt("Accounts")}
        headerAction={
          readOnly ? null : (
            <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
              <PlusIcon />
              <T>Add account</T>
            </Button>
          )
        }
      >
        {accounts.map((account) => {
          const selected = account.instanceId === selectedInstanceId;
          return (
            <SettingsRow
              key={account.instanceId}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{account.label}</span>
                  <AccountStatus account={account} />
                </span>
              }
              description={
                account.email ? (
                  <RedactedSensitiveText
                    value={account.email}
                    ariaLabel={gt("Toggle account email visibility")}
                    revealTooltip={gt("Click to reveal email")}
                    hideTooltip={gt("Click to hide email")}
                    className="max-w-full truncate"
                  />
                ) : account.authStatus === "unauthenticated" ? (
                  gt("Open the account and sign in.")
                ) : undefined
              }
              control={
                <div className="flex items-center gap-1">
                  <Switch
                    checked={account.enabled}
                    disabled={readOnly}
                    aria-label={
                      account.enabled
                        ? gt("Disable {account} account", { account: account.label })
                        : gt("Enable {account} account", { account: account.label })
                    }
                    onCheckedChange={(enabled) => void onToggleEnabled(account, enabled)}
                  />
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={selected}
                    onClick={() => onSelect(account.instanceId)}
                  >
                    {selected ? gt("Selected") : gt("Select account")}
                  </Button>
                  {readOnly ? null : (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt("Remove {account}", { account: account.label })}
                      onClick={() => onRemove(account)}
                    >
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              }
            />
          );
        })}
      </SettingsSection>

      {supportsBilling ? (
        <SettingsSection title={gt("Billed from")}>
          {pool ? (
            <SettingsRow
              title={gt("Pool accounts")}
              description={
                failsOver
                  ? gt(
                      "Start each new thread on the account with the most measured headroom, and move a thread to another account when its account hits a usage limit. Models set to a specific account still run there.",
                    )
                  : gt(
                      "Start each new thread on the account with the most measured headroom. Only accounts that report their usage take part, so managed ChatGPT accounts are left out. {provider} threads stay on their account when it hits a usage limit, because {provider} cannot continue a thread on another account. Models set to a specific account still run there.",
                      { provider: driverLabel },
                    )
              }
              control={
                <Switch
                  checked={pool.enabled}
                  disabled={readOnly}
                  onCheckedChange={(checked) => pool.onChange(Boolean(checked))}
                  aria-label={gt("Pool {provider} accounts", { provider: driverLabel })}
                />
              }
            />
          ) : null}
          {billable.length < 2 ? (
            <SettingsRow
              title={gt("One {provider} account", { provider: driverLabel })}
              description={
                pooled && failsOver
                  ? gt(
                      "Add another account to spread models across accounts. Each thread stays on one account, and moves to another when its account hits a usage limit.",
                    )
                  : gt(
                      "Add another account to spread models across accounts. Each thread stays on one account.",
                    )
              }
            />
          ) : models.length === 0 ? (
            <SettingsRow
              title={
                hasReportedModels
                  ? gt("No models are available for this provider.")
                  : gt("No models yet")
              }
              description={
                hasReportedModels
                  ? undefined
                  : gt("Sign in and refresh the accounts to list their models here.")
              }
            />
          ) : (
            <div
              inert={readOnly}
              aria-disabled={readOnly || undefined}
              className={readOnly ? "opacity-50 select-none" : undefined}
            >
              <p className="px-4 pt-3 text-xs text-muted-foreground">
                {!pooled ? (
                  <T>
                    With All accounts, a new thread runs on the account picked in the model picker.
                    A specific account always runs the model.
                  </T>
                ) : failsOver ? (
                  <T>
                    With All accounts, a new thread starts on the account with the most headroom and
                    stays there, moving to another account only when its account hits a usage limit.
                    A specific account always runs the model.
                  </T>
                ) : (
                  <T>
                    With All accounts, a new thread starts on the account with the most headroom and
                    stays there, even when its account hits a usage limit. A specific account always
                    runs the model.
                  </T>
                )}
              </p>
              {models.map((model) => (
                <SettingsRow
                  key={model.slug}
                  title={model.name}
                  control={
                    <Select
                      value={model.instanceId ?? ALL_ACCOUNTS}
                      onValueChange={(value) =>
                        onRouteChange(
                          model.slug,
                          value === ALL_ACCOUNTS || value === null
                            ? null
                            : (value as ProviderInstanceId),
                        )
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={gt("Billed from for {model}", { model: model.name })}
                      >
                        <SelectValue>
                          {(value: string | null) =>
                            value && value !== ALL_ACCOUNTS
                              ? (labels.get(value as ProviderInstanceId) ?? value)
                              : allAccounts
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        <SelectItem value={ALL_ACCOUNTS}>{allAccounts}</SelectItem>
                        {model.accounts.map((account) => (
                          <SelectItem
                            key={account.instanceId}
                            value={account.instanceId}
                            disabled={account.compatible === false}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="min-w-0 truncate">{account.label}</span>
                              {account.compatible === false ? (
                                <Badge variant="outline" size="sm">
                                  {gt("Unavailable", {
                                    $context: "account cannot run this model",
                                  })}
                                </Badge>
                              ) : null}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  }
                />
              ))}
            </div>
          )}
        </SettingsSection>
      ) : null}

      {!adding ? null : driver === "codex" ? (
        // Codex accounts are managed homes that share one Codex state, not isolated instances.
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onAccountCreated={(instanceId) => setCreatedCodexAccount(instanceId)}
          onClose={() => finishAdding(createdCodexAccount)}
        />
      ) : (
        <AddProviderAccountDialog
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          driver={driver}
          accountCount={accounts.length}
          onClose={finishAdding}
        />
      )}
    </>
  );
}
