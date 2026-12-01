import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveLogicalProviderInstanceEntries,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { modelAccountChoices } from "./ProviderModelPicker.logical";

const driver = ProviderDriverKind.make("antigravity");
const provider = (instanceId: string, models: ReadonlyArray<string>, enabled = true) => ({
  instanceId: instanceId as ProviderInstanceId,
  driver,
  enabled,
  installed: true,
  version: null,
  status: "ready" as const,
  auth: { status: "authenticated" as const },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
});

const logicalEntry = deriveLogicalProviderInstanceEntries(
  deriveProviderInstanceEntries([
    provider("antigravity", ["gemini-4-neon", "gemini-4-hydrogen"]),
    provider("antigravity_work", ["gemini-4-hydrogen", "gemini-4-argon"]),
  ]),
)[0]!;

describe("logical model account routing", () => {
  it("marks accounts that do not expose the model as incompatible", () => {
    expect(
      modelAccountChoices(logicalEntry, "gemini-4-neon").map((choice) => [
        choice.entry.instanceId,
        choice.compatible,
        choice.selectable,
      ]),
    ).toEqual([
      ["antigravity", true, true],
      ["antigravity_work", false, false],
    ]);
  });

  it("does not make a disabled or unavailable account selectable even when it offers the model", () => {
    const entry = deriveLogicalProviderInstanceEntries(
      deriveProviderInstanceEntries([
        provider("antigravity", ["gemini-4-neon"], false),
        provider("antigravity_work", ["gemini-4-neon"], true),
      ]),
    )[0]!;

    expect(
      modelAccountChoices(entry, "gemini-4-neon").map((choice) => [
        choice.entry.instanceId,
        choice.compatible,
        choice.selectable,
      ]),
    ).toEqual([
      ["antigravity", true, false],
      ["antigravity_work", true, true],
    ]);
  });
});
