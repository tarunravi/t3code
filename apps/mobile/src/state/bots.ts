import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { botModelDefaultsKey } from "@t3tools/client-runtime/state/models";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  selectEnvironmentQueryData,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentsWithScope } from "./session";
import { serverEnvironment } from "./server";

const botsList = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:bots:list",
  refreshTrigger: ({ environmentId }) =>
    Atom.map(serverEnvironment.settingsValueAtom(environmentId), botModelDefaultsKey),
  execute: (_input: null) =>
    executeConnectedEnvironmentHttpRequest({
      group: "bots",
      method: "GET",
      url: (urls) => urls.list(),
      timeoutMs: 8_000,
      request: ({ client, headers }) => client.list({ headers }),
    }),
});

export const createBotThread = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:bots:create-thread",
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => JSON.stringify([environmentId, input.handle]),
  },
  execute: (params: { readonly handle: string }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "bots",
      method: "POST",
      url: (urls) => urls.createThread({ params }),
      timeoutMs: 8_000,
      request: ({ client, headers }) => client.createThread({ headers, params }),
    }),
});

type BotSettingsTarget = { readonly handle: string };
const botSettingsConcurrency = {
  mode: "singleFlight",
  key: ({ environmentId, input }: { environmentId: EnvironmentId; input: BotSettingsTarget }) =>
    JSON.stringify([environmentId, input.handle]),
} as const;

export const updateBotModel = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:bots:update-model",
  concurrency: botSettingsConcurrency,
  execute: ({
    handle,
    preferredModel,
  }: BotSettingsTarget & {
    readonly preferredModel: Pick<ModelSelection, "instanceId" | "model"> | null;
  }) => {
    const params = { handle };
    return executeConnectedEnvironmentHttpRequest({
      group: "bots",
      method: "PATCH",
      url: (urls) => urls.updateSettings({ params }),
      timeoutMs: 8_000,
      request: ({ client, headers }) =>
        client.updateSettings({ headers, params, payload: { preferredModel } }),
    });
  },
});

export const archiveBot = createEnvironmentCommand(connectionAtomRuntime, {
  label: "mobile:bots:archive",
  concurrency: botSettingsConcurrency,
  execute: (params: BotSettingsTarget) =>
    executeConnectedEnvironmentHttpRequest({
      group: "bots",
      method: "DELETE",
      url: (urls) => urls.archive({ params }),
      timeoutMs: 8_000,
      request: ({ client, headers }) => client.archive({ headers, params }),
    }),
});

export function botListAtom(environmentId: EnvironmentId) {
  return botsList({ environmentId, input: null });
}

export function useBotRoster(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
) {
  const allowed = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const rosterAtom = useMemo(
    () =>
      Atom.make((get) =>
        environments.flatMap((environment) => {
          const { environmentId } = environment;
          if (!allowed.has(environmentId)) return [];
          return (selectEnvironmentQueryData(get(botListAtom(environmentId)))?.bots ?? []).map(
            (bot) => ({ ...bot, environmentId }),
          );
        }),
      ),
    [allowed, environments],
  );
  return useAtomValue(rosterAtom);
}
