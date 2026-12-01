import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";

import { firstUsableSelection, resolveBotModelSelection } from "./BotRuntime.ts";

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
  it("takes the first usable provider on its default model, with no Grok preference", () => {
    const pick = firstUsableSelection([
      provider("codex", { installed: false, status: "error" }),
      provider("claude"),
      provider("grok"),
    ]);
    assert.deepStrictEqual(pick, {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-b",
    });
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

describe("bot model order", () => {
  const select = (instanceId: string, model: string): ModelSelection => ({
    instanceId: ProviderInstanceId.make(instanceId),
    model,
  });
  const NOW = Date.parse("2026-11-30T12:00:00.000Z");
  const outOfQuota = {
    usageLimits: {
      windows: [{ id: "weekly", label: "Weekly", usedPercent: 100, resetsAt: null }],
    },
  } as unknown as Partial<ServerProvider>;
  const settings = (
    bots: Partial<typeof DEFAULT_SERVER_SETTINGS.bots>,
    defaultModel = select("codex", "codex-a"),
  ) => ({
    ...DEFAULT_SERVER_SETTINGS,
    defaultModelSelection: defaultModel,
    bots: { ...DEFAULT_SERVER_SETTINGS.bots, ...bots },
  });
  const pick = (
    preferredModel: { instanceId: string; model: string } | null,
    botSettings: ReturnType<typeof settings>,
    providers: ReadonlyArray<ServerProvider>,
  ) =>
    resolveBotModelSelection({
      bot: { preferredModel },
      settings: botSettings,
      providers,
      now: NOW,
    });

  const everyone = [provider("grok"), provider("claude"), provider("codex"), provider("cursor")];

  it("takes the bot's own model first", () => {
    assert.deepStrictEqual(
      pick(
        { instanceId: "grok", model: "grok-a" },
        settings({ parentModelSelection: select("claude", "claude-a") }),
        everyone,
      ),
      select("grok", "grok-a"),
    );
  });

  it("keeps a bot's model when only another account of its provider offers it", () => {
    const antigravity = ProviderDriverKind.make("antigravity");
    const neon = "gemini-4-neon";
    const work = ProviderInstanceId.make("antigravity_work");
    const defaults = settings({ parentModelSelection: select("grok", "grok-a") });
    assert.deepStrictEqual(
      pick(
        { instanceId: "antigravity", model: neon },
        { ...defaults, providerInstances: { [work]: { driver: antigravity, enabled: true } } },
        [
          provider("antigravity", { models: [model("gemini-4-hydrogen")] }),
          provider(work, { driver: antigravity, models: [model(neon)] }),
          provider("grok"),
        ],
      ),
      select(work, neon),
    );
  });

  it("then the bot parent model", () => {
    assert.deepStrictEqual(
      pick(null, settings({ parentModelSelection: select("claude", "claude-a") }), everyone),
      select("claude", "claude-a"),
    );
  });

  it("then the first usable fallback when the parent is unusable or out of quota", () => {
    const chain = settings({
      parentModelSelection: select("claude", "claude-a"),
      fallbackModelSelections: [select("cursor", "cursor-a"), select("grok", "grok-a")],
    });
    assert.deepStrictEqual(
      pick(null, chain, [
        provider("claude", outOfQuota),
        provider("cursor", { enabled: false }),
        provider("grok"),
        provider("codex"),
      ]),
      select("grok", "grok-a"),
    );
    // An unusable bot pin gives way to the same chain.
    assert.deepStrictEqual(
      pick({ instanceId: "claude", model: "claude-a" }, chain, [
        provider("claude", { auth: { status: "unauthenticated" } }),
        provider("cursor"),
      ]),
      select("cursor", "cursor-a"),
    );
  });

  it("then the default new-thread selection, then the first usable provider", () => {
    const chain = settings({ parentModelSelection: select("claude", "claude-a") });
    assert.deepStrictEqual(
      pick(null, chain, [provider("claude", { enabled: false }), provider("codex")]),
      select("codex", "codex-a"),
    );
    assert.deepStrictEqual(
      pick(null, chain, [
        provider("claude", { enabled: false }),
        provider("codex", { installed: false, status: "error" }),
        provider("cursor"),
      ]),
      select("cursor", "cursor-b"),
    );
  });

  it("keeps the first candidate while providers are still being checked", () => {
    assert.deepStrictEqual(
      pick(null, settings({ parentModelSelection: select("claude", "claude-a") }), []),
      select("claude", "claude-a"),
    );
  });
});

describe("a bot without any configured default", () => {
  it("runs on the first usable provider's default model, not the text-generation model", () => {
    assert.deepStrictEqual(
      resolveBotModelSelection({
        bot: { preferredModel: null },
        settings: DEFAULT_SERVER_SETTINGS,
        providers: [provider("codex", { enabled: false }), provider("claudeAgent")],
        now: Date.parse("2026-11-30T12:00:00.000Z"),
      }),
      { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claudeAgent-b" },
    );
  });
});
