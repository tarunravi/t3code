import { providerOffersModel } from "@t3tools/shared/accountPooling";

import {
  isProviderInstancePickerReady,
  type LogicalProviderInstanceEntry,
  type ProviderInstanceEntry,
} from "../../providerInstances";

export interface ModelAccountChoiceState {
  readonly entry: ProviderInstanceEntry;
  readonly compatible: boolean;
  readonly selectable: boolean;
}

/** Every account of a logical provider, with whether it can run one model now. */
export function modelAccountChoices(
  logicalEntry: LogicalProviderInstanceEntry,
  model: string,
  offersModel: (entry: ProviderInstanceEntry, model: string) => boolean = (entry, model) =>
    providerOffersModel(entry.snapshot, model),
): ReadonlyArray<ModelAccountChoiceState> {
  return logicalEntry.accountEntries.map((entry) => {
    const compatible = offersModel(entry, model);
    return {
      entry,
      compatible,
      selectable: compatible && isProviderInstancePickerReady(entry),
    };
  });
}
