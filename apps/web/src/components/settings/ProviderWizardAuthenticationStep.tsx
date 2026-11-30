import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { WizardFooter, WizardPanel } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import {
  SIGN_IN_DISCOVERY_TIMEOUT_MS,
  wizardAuthView,
} from "./ProviderWizardAuthenticationStep.logic";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

export function ProviderWizardAuthenticationStep({
  environmentId,
  environmentLabel,
  instanceId,
  onFinish,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly onFinish: () => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const query = useEnvironmentQuery(
    serverEnvironment.providerAuthState({ environmentId, input: { instanceId } }),
    useMessages(),
  );
  const auth = query.data;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const view = wizardAuthView({ provider, auth, hasQueryError: query.error !== null });
  const signedIn = view.kind === "signedIn";
  const discovering = view.kind === "discovering";
  const [timedOutInstanceId, setTimedOutInstanceId] = useState<ProviderInstanceId | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer bounds discovery so a query that never answers ends in an error, not a spinner
  useEffect(() => {
    if (!discovering) return;
    const timer = setTimeout(() => setTimedOutInstanceId(instanceId), SIGN_IN_DISCOVERY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [discovering, instanceId]);
  const discoveryTimedOut = discovering && timedOutInstanceId === instanceId;
  const isDiscovering = discovering && !discoveryTimedOut;
  const canAuthenticate = view.kind === "signIn";

  return (
    <>
      <WizardPanel className="min-h-72">
        <SettingsGroup variant="plain">
          {provider && (canAuthenticate || signedIn) ? (
            <ProviderAuthenticationSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              instanceId={instanceId}
              provider={{
                ...provider,
                setup: {
                  ...provider.setup,
                  canInstall: provider.setup?.canInstall ?? false,
                  canAuthenticate,
                },
              }}
              readOnly={false}
            />
          ) : (
            <SettingsRow
              title={gt("Account")}
              description={
                isDiscovering
                  ? gt("Discovering sign-in methods…")
                  : (query.error ??
                    (discoveryTimedOut
                      ? gt(
                          "Could not load this account's sign-in options. Close this dialog and sign in from the account's settings, or try again later.",
                        )
                      : null) ??
                    auth?.message ??
                    gt("No in-app sign-in advertised. Follow the provider's docs to finish setup."))
              }
              control={
                isDiscovering ? (
                  <Button disabled size="sm" variant="outline">
                    <T>Sign in</T>
                  </Button>
                ) : provider?.setup?.documentationUrl ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                    }
                  >
                    <T>Open docs</T>
                  </Button>
                ) : undefined
              }
            />
          )}
        </SettingsGroup>
      </WizardPanel>
      <WizardFooter>
        <Button
          size="sm"
          variant={signedIn ? "default" : "outline"}
          disabled={active}
          onClick={onFinish}
        >
          {signedIn ? gt("Done") : gt("Skip for now")}
        </Button>
      </WizardFooter>
    </>
  );
}
