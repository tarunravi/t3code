import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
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

const botsList = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:bots:list",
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
