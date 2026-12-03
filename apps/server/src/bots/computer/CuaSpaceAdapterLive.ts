import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import type { ChildProcessSpawner } from "effect/process";

import { layer as cliLayer } from "./CliCuaSpaceAdapter.ts";
import { layer as fakeLayer } from "./FakeCuaSpaceAdapter.ts";
import * as CuaSpaceAdapter from "./CuaSpaceAdapter.ts";

/** Read once at module load so the lint-clean adapter switch stays out of Effect code. */
const ADAPTER_KIND = process.env.T3_BOT_COMPUTER_ADAPTER;

// `T3_BOT_COMPUTER_ADAPTER=fake` forces the deterministic in-memory adapter.
// Kept apart from CuaSpaceAdapter.ts so the interface never imports its impls.
export const layer: Layer.Layer<
  CuaSpaceAdapter.CuaSpaceAdapter,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> = Layer.unwrap(Effect.sync(() => (ADAPTER_KIND === "fake" ? fakeLayer : cliLayer)));
