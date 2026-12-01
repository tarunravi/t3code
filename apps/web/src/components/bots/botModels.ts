import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";

import { usePrimarySettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  deriveLogicalProviderInstanceEntries,
  logicalInstanceIdInEntries,
  providerInstanceEntriesFor,
} from "~/providerInstances";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerProvidersAtom } from "~/state/server";

import { getDisplayModelName } from "../chat/providerIconUtils";

export interface BotModelRef {
  readonly instanceId: string;
  readonly model: string;
}

/**
 * The provider instances and models a bot can run on: the primary server's,
 * since bots live there. `label` names a selection the way the model picker does.
 */
export function useBotModelChoices() {
  const environmentId = usePrimaryEnvironmentId();
  const settings = usePrimarySettings();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const logicalEntries = deriveLogicalProviderInstanceEntries(entries);
  const entryFor = (selection: BotModelRef) => {
    const instanceId = logicalInstanceIdInEntries(
      logicalEntries,
      selection.instanceId as ProviderInstanceId,
    );
    return logicalEntries.find((entry) => entry.instanceId === instanceId);
  };
  const optionsFor = (selection: BotModelRef | null) =>
    getCustomModelOptionsByInstance(
      settings,
      providers,
      (selection?.instanceId ?? null) as ProviderInstanceId | null,
      selection?.model ?? null,
    );
  const label = (selection: BotModelRef) => {
    const entry = entryFor(selection);
    const model = entry?.models.find(
      (candidate) =>
        candidate.slug === selection.model || candidate.aliases?.includes(selection.model),
    );
    return model ? getDisplayModelName(model) : selection.model;
  };
  const firstAvailable = logicalEntries.find(
    (entry) => entry.isAvailable && entry.models.length > 0,
  );
  const firstModel =
    firstAvailable?.models.find((model) => model.isDefault === true) ?? firstAvailable?.models[0];
  // Where an empty picker opens; a pick still has to be made.
  const pickerStart: ModelSelection | null =
    firstAvailable && firstModel
      ? { instanceId: firstAvailable.instanceId, model: firstModel.slug }
      : null;
  return { environmentId, settings, entries, optionsFor, label, pickerStart, entryFor };
}

export const sameBotModel = (left: BotModelRef | null, right: BotModelRef | null) =>
  left?.instanceId === right?.instanceId && left?.model === right?.model;
