import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderCredentialDistributionPlan,
  ProviderCredentialDistributionResult,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { m } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

const commandOptions = { reportFailure: false, reportDefect: false };

function errorText(error: unknown, fallback: string) {
  const failure = squashAtomCommandFailure(error as never);
  return failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : fallback;
}

export function DistributeSignInDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
  instanceId,
  provider,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const planCommand = useAtomCommand(
    serverEnvironment.providerCredentialDistributionPlan,
    commandOptions,
  );
  const distributeCommand = useAtomCommand(
    serverEnvironment.providerCredentialDistributionDistribute,
    commandOptions,
  );
  const [plan, setPlan] = useState<ProviderCredentialDistributionPlan | null>(null);
  const [result, setResult] = useState<ProviderCredentialDistributionResult | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runRef = useRef(0);

  const refreshPlan = useEffectEvent(async () => {
    const run = runRef.current + 1;
    runRef.current = run;
    setPlan(null);
    setResult(null);
    setSelected(new Set());
    setError(null);
    setBusy(true);
    try {
      const outcome = await planCommand({ environmentId, input: { instanceId } });
      if (runRef.current === run) {
        if (outcome._tag === "Success") {
          setPlan(outcome.value);
          setSelected(
            new Set(
              outcome.value.targets
                .filter((target) => target.status === "eligible")
                .map((target) => target.environmentId),
            ),
          );
        } else if (!isAtomCommandInterrupted(outcome)) {
          setError(errorText(outcome, gt("Could not check the linked environments.")));
        }
      }
    } catch {
      if (runRef.current === run) setError(gt("Could not check the linked environments."));
    }
    if (runRef.current === run) setBusy(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the server-side dry run each time this dialog opens for another provider
  useEffect(() => {
    if (open) queueMicrotask(() => void refreshPlan());
  }, [open]);

  const distribute = async () => {
    if (selected.size === 0) return;
    const run = runRef.current + 1;
    runRef.current = run;
    setBusy(true);
    setError(null);
    const outcome = await distributeCommand({
      environmentId,
      input: {
        instanceId,
        targetEnvironmentIds: [...selected] as [EnvironmentId, ...EnvironmentId[]],
      },
    });
    if (runRef.current !== run) return;
    setBusy(false);
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      return;
    }
    if (!isAtomCommandInterrupted(outcome)) {
      setError(errorText(outcome, gt("Could not distribute the sign-in.")));
    }
  };

  const providerName = provider.displayName ?? provider.driver;
  const eligibleCount = plan?.targets.filter((target) => target.status === "eligible").length ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Distribute sign-in</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4 text-sm">
            <p className="text-muted-foreground">
              {gt(
                "Copy the {provider} sign-in from {environment} to selected linked environments. This is a dry run first; nothing is copied until you choose Distribute.",
                { provider: providerName, environment: environmentLabel },
              )}
            </p>
            <p
              role="note"
              className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs"
            >
              <T>
                Credentials are stored plaintext at rest by each server. Copying this sign-in
                increases the number of hosts storing it. Automatic rollback is not available in
                this MVP; sign out on the target environment to remove it.
              </T>
            </p>
            {busy && !plan ? (
              <p role="status" className="text-muted-foreground">
                <T>Checking linked environments…</T>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
            {plan ? (
              <>
                {plan.support !== "ready" ? (
                  <p role="status" className="text-destructive">
                    {plan.supportDetail ?? gt("This sign-in cannot be distributed.")}
                  </p>
                ) : null}
                {plan.targets.length === 0 ? (
                  <p className="text-muted-foreground">
                    <T>No linked environments are available.</T>
                  </p>
                ) : (
                  <div className="grid gap-2">
                    {plan.targets.map((target) => {
                      const enabled = plan.support === "ready" && target.status === "eligible";
                      return (
                        <label
                          key={target.environmentId}
                          className="flex cursor-pointer items-start gap-3 rounded-md border p-3 data-disabled:cursor-default data-disabled:opacity-60"
                          data-disabled={!enabled || undefined}
                        >
                          <Checkbox
                            className="mt-0.5"
                            checked={selected.has(target.environmentId)}
                            disabled={!enabled || busy}
                            onCheckedChange={(checked) => {
                              const next = new Set(selected);
                              if (checked === true) next.add(target.environmentId);
                              else next.delete(target.environmentId);
                              setSelected(next);
                            }}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium">{target.label}</span>
                            <span className="block text-xs text-muted-foreground">
                              {target.detail ??
                                (target.status === "eligible" ? (
                                  <T>Ready to receive this sign-in.</T>
                                ) : (
                                  gt("Status: {status}", { status: target.status })
                                ))}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </>
            ) : null}
            {result ? (
              <div className="grid gap-2" role="status">
                <p className="font-medium">
                  <T>Distribution results</T>
                </p>
                {result.targets.map((target) => (
                  <div key={target.environmentId} className="rounded-md border p-3">
                    <div className="font-medium">{target.label}</div>
                    <div className="text-xs text-muted-foreground">
                      {target.detail ?? gt("Status: {status}", { status: target.status })}
                    </div>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">
                  <T>
                    Automatic rollback is not available. This MVP never asks the provider to revoke
                    the shared credential.
                  </T>
                </p>
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>
            <T>Close</T>
          </DialogClose>
          {!result ? (
            <Button
              type="button"
              data-slot="dialog-action"
              disabled={
                busy || plan?.support !== "ready" || eligibleCount === 0 || selected.size === 0
              }
              onClick={() => void distribute()}
            >
              {busy && plan ? gt("Distributing…") : gt("Distribute sign-in")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
