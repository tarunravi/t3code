import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { m as resolveMessage } from "~/i18n/messages";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { newProviderAccount } from "./ProviderAccounts.logic";
import { providerClients } from "./providerDriverMeta";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { SettingsRow } from "./settingsLayout";

/**
 * Adds one more account of a multi-account driver: a new instance with its own sign-in, which
 * the dialog starts right after creating it. Codex keeps its managed-home AddCodexAccountDialog.
 */
export function AddProviderAccountDialog({
  environmentId,
  environmentLabel,
  driver,
  accountCount,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly driver: ProviderDriverKind;
  /** Accounts the driver has now, which numbers the suggested name. */
  readonly accountCount: number;
  /** Called with the new account once it exists, or null when none was added. */
  readonly onClose: (created: ProviderInstanceId | null) => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const driverLabel = providerClients.get(driver)?.label ?? driver;
  const [name, setName] = useState(() =>
    gt("Account {count}", {
      count: accountCount + 1,
      $context: "default name for another account of a provider",
    }),
  );
  const [created, setCreated] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const existingIds = new Set([
    "codex",
    "claudeAgent",
    ...Object.keys(settings.providerInstances ?? {}),
    ...providers.map((provider) => provider.instanceId),
  ]);
  const account = newProviderAccount(driver, driverLabel, name, existingIds);

  const createAccount = async () => {
    if (pending || !name.trim() || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setPending(true);
    const instanceId = ProviderInstanceId.make(account.instanceId);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId,
      instance: { driver, enabled: true, displayName: account.displayName },
    });
    setPending(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not add the account"),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("The settings update failed."),
      });
      return;
    }
    setCreated({ instanceId, displayName: account.displayName });
  };
  const close = () => onClose(created?.instanceId ?? null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <WizardPopup size="wide">
        <WizardHeader
          title={
            created ? created.displayName : gt("Add {provider} account", { provider: driverLabel })
          }
          description={gt(
            "Each account is its own {provider} instance with its own sign-in. Sign in to the other account on the next step.",
            { provider: driverLabel },
          )}
        />
        {created ? (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={created.instanceId}
            onFinish={close}
          />
        ) : (
          <>
            <WizardPanel>
              <form
                id="add-provider-account"
                onSubmit={(event) => {
                  event.preventDefault();
                  void createAccount();
                }}
              >
                <SettingsRow
                  title={gt("Account name")}
                  description={gt("Shown in the provider list, the model picker, and Billed from.")}
                  control={
                    <Input
                      aria-label={gt("Account name")}
                      value={name}
                      disabled={pending}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={gt("e.g. Personal or Work")}
                    />
                  }
                />
              </form>
            </WizardPanel>
            <WizardFooter>
              <Button variant="outline" disabled={pending} onClick={close}>
                <T>Cancel</T>
              </Button>
              <Button
                type="submit"
                form="add-provider-account"
                disabled={pending || !name.trim() || !canManageProviders}
              >
                {pending ? gt("Adding account…") : gt("Continue")}
              </Button>
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
