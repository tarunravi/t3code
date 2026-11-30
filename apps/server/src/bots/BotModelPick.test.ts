import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";

import { firstUsableSelection } from "./BotRuntime.ts";

type Model = ServerProvider["models"][number];
const model = (slug: string, extra: Partial<Model> = {}): Model => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...extra,
});

function provider(id: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-30T06:00:00.000Z",
    models: [model(`${id}-a`), model(`${id}-b`, { isDefault: true })],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("a fresh install's bot model", () => {
  it("prefers Grok on its default model when Codex is not installed", () => {
    const pick = firstUsableSelection([
      provider("codex", { installed: false, status: "error" }),
      provider("claude"),
      provider("grok"),
    ]);
    assert.deepStrictEqual(pick, { instanceId: ProviderInstanceId.make("grok"), model: "grok-b" });
  });

  it("takes any usable provider when Grok is not set up", () => {
    const pick = firstUsableSelection([
      provider("grok", { auth: { status: "unauthenticated" } }),
      provider("claude", { models: [model("old", { isLegacy: true }), model("new")] }),
    ]);
    assert.deepStrictEqual(pick, { instanceId: ProviderInstanceId.make("claude"), model: "new" });
  });

  it("never picks the dev replay agent", () => {
    assert.isNull(firstUsableSelection([provider("devReplay")]));
  });

  it("is null when nothing is usable yet", () => {
    assert.isNull(firstUsableSelection([provider("codex", { enabled: false })]));
  });
});
