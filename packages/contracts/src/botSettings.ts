import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** One model a bot may hand work to. Options stay with the delegating call. */
export const BotSubagentModel = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type BotSubagentModel = typeof BotSubagentModel.Type;

/**
 * Host-independent Cua/Space config for bot computers. Every value a deploy
 * would tune lives here or in `T3_CUA_*` env vars, so no host is hardcoded.
 */
export const BotComputerSettings = Schema.Struct({
  /** Master switch for the bot_computer_* tools and HTTP surface. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** cua `--on` target when an attach request does not name one. */
  defaultTarget: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("local"))),
  /** Override for `CUA_DAEMON`; null uses the local daemon socket. */
  daemonAddress: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  defaultImage: Schema.String.pipe(
    Schema.withDecodingDefault(Effect.succeed("ghcr.io/trycua/linux:24.04")),
  ),
  defaultNetwork: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("internet"))),
});
export type BotComputerSettings = typeof BotComputerSettings.Type;

const DEFAULT_BOT_COMPUTER_SETTINGS: BotComputerSettings = Schema.decodeSync(BotComputerSettings)(
  {},
);

/**
 * Model defaults every bot follows unless its own `preferredModel` is set.
 * `parentModelSelection` runs the bot's threads; the fallback chain is tried in
 * order when that provider is unusable or out of quota. A null `subagentModels`
 * lets bots delegate to any model; a list restricts delegated tasks to it.
 */
export const BotModelSettings = Schema.Struct({
  parentModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  fallbackModelSelections: Schema.Array(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  subagentModels: Schema.NullOr(Schema.Array(BotSubagentModel)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** Persistent Cua Spaces a bot may attach and drive; see `bot_computer_*`. */
  computer: BotComputerSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_BOT_COMPUTER_SETTINGS)),
  ),
});
export type BotModelSettings = typeof BotModelSettings.Type;

export const DEFAULT_BOT_MODEL_SETTINGS: BotModelSettings = Schema.decodeSync(BotModelSettings)({});

/** Whether `subagentModels` lets a bot delegate to this instance and model. */
export function botSubagentModelAllowed(
  settings: Pick<BotModelSettings, "subagentModels">,
  selection: { readonly instanceId: string; readonly model: string },
): boolean {
  return (
    settings.subagentModels === null ||
    settings.subagentModels.some(
      (entry) => entry.instanceId === selection.instanceId && entry.model === selection.model,
    )
  );
}
