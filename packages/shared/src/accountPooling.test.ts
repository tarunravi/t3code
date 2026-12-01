import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  accountHeadroom,
  accountQuotaScope,
  isAccountSwitch,
  logicalInstanceIdFor,
  providerOffersModel,
  rankPoolAccounts,
  shareScopeCooldowns,
  unionProviderModelCatalog,
  shareScopeUsage,
} from "./accountPooling.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const fresh = "2026-09-03T11:30:00.000Z";

type WindowInput = Partial<ServerProviderUsageWindow> &
  Pick<ServerProviderUsageWindow, "id" | "usedPercent">;

function account(
  instanceId: string,
  driver: string,
  windows: ReadonlyArray<WindowInput> | null,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: fresh,
    models: [],
    slashCommands: [],
    skills: [],
    ...(windows === null
      ? {}
      : {
          usageLimits: {
            checkedAt: fresh,
            windows: windows.map((window) => ({
              kind: "weekly" as const,
              label: window.id,
              ...window,
            })),
          },
        }),
    ...overrides,
  };
}

const codexAuth = (
  email: string,
  workspaceId: string,
  extra: Partial<ServerProvider["auth"]> = {},
) =>
  ({ auth: { status: "authenticated", type: "chatgpt", email, workspaceId, ...extra } }) as const;

describe("accountHeadroom", () => {
  it("reads the Codex plan windows, ignoring reset windows and credits behind a plan", () => {
    const codex = account("codex", "codex", [
      { id: "primary", usedPercent: 30 },
      { id: "secondary", usedPercent: 65 },
      { id: "individual", usedPercent: 100 },
      { id: "old", usedPercent: 100, resetsAt: "2026-09-03T11:30:00.000Z" },
    ]);
    expect(accountHeadroom(codex, now, "gpt-6.1-sol")).toEqual({
      reading: "fresh",
      usedPercent: 65,
      exhausted: undefined,
    });
    const creditsOnly = account("codex", "codex", [{ id: "individual", usedPercent: 100 }]);
    expect(accountHeadroom(creditsOnly, now, "gpt-6.1-sol").exhausted?.id).toBe("individual");
  });

  it("scopes Antigravity windows to the model family", () => {
    const antigravity = account("antigravity", "antigravity", [
      { id: "gemini-weekly", usedPercent: 20 },
      { id: "3p-weekly", usedPercent: 90 },
    ]);
    expect(accountHeadroom(antigravity, now, "gemini-4-neon").usedPercent).toBe(20);
    expect(accountHeadroom(antigravity, now, "claude-fable-5-1").usedPercent).toBe(90);
  });

  it("lets Cursor auto models spill over to the API allowance", () => {
    const cursor = account("cursor", "cursor", [
      { id: "autoPercentUsed", usedPercent: 100 },
      { id: "apiPercentUsed", usedPercent: 40 },
    ]);
    expect(accountHeadroom(cursor, now, "composer-2")).toMatchObject({
      usedPercent: 40,
      exhausted: undefined,
    });
    expect(accountHeadroom(cursor, now, "gpt-6.1-sol").usedPercent).toBe(40);
  });

  it("tells stale readings from missing and unsupported usage", () => {
    expect(accountHeadroom(account("a", "cursor", null), now, "composer-2").reading).toBe("none");
    const stale = account("b", "cursor", [{ id: "apiPercentUsed", usedPercent: 10 }]);
    expect(
      accountHeadroom(
        { ...stale, usageLimits: { ...stale.usageLimits!, checkedAt: "2026-09-03T10:00:00.000Z" } },
        now,
        "gpt-6.1-sol",
      ),
    ).toMatchObject({ reading: "stale", usedPercent: 10 });
    expect(
      accountHeadroom(
        {
          ...stale,
          usageLimits: { ...stale.usageLimits!, unavailable: { reason: "unsupported" } },
        },
        now,
        "gpt-6.1-sol",
      ).reading,
    ).toBe("none");
  });
});

describe("accountQuotaScope", () => {
  it("verifies only native ChatGPT Codex logins, per email and workspace", () => {
    const scope = (overrides: Partial<ServerProvider>) =>
      accountQuotaScope(account("codex", "codex", null, overrides));
    const personal = scope(codexAuth("Me@example.com", "ws-personal"));
    expect(personal).toBeDefined();
    expect(scope(codexAuth("me@example.com", "ws-personal"))).toBe(personal);
    expect(scope(codexAuth("me@example.com", "ws-team"))).not.toBe(personal);
    expect(scope(codexAuth("me@example.com", "ws-team", { subscriptionSharing: true }))).toBe(
      undefined,
    );
    expect(scope(codexAuth("me@example.com", "ws-team", { endpoint: "https://proxy" }))).toBe(
      undefined,
    );
    expect(scope(codexAuth("me@example.com", "ws-team", { type: "apiKey" }))).toBe(undefined);
    expect(scope({ auth: { status: "authenticated", type: "chatgpt", email: "a@b.c" } })).toBe(
      undefined,
    );
  });

  it("falls back to the instance for drivers that do not require verification", () => {
    expect(accountQuotaScope(account("cursor_work", "cursor", null))).toBe("cursor#cursor_work");
    expect(accountQuotaScope(account("claude", "claudeAgent", null))).toBeUndefined();
  });
});

describe("duplicate physical logins", () => {
  const same = { auth: { status: "authenticated" as const, email: "me@example.com" } };

  it("share the freshest measurement and the latest cooldown", () => {
    const probed = account("cursor", "cursor", [{ id: "apiPercentUsed", usedPercent: 70 }], same);
    const unprobed = account("cursor_dup", "cursor", null, same);
    const other = account("cursor_other", "cursor", [{ id: "apiPercentUsed", usedPercent: 50 }]);
    const shared = shareScopeUsage([probed, unprobed, other]);
    expect(shared[1]?.usageLimits).toBe(probed.usageLimits);
    expect(shared[2]).toBe(other);
    const cooldowns = shareScopeCooldowns(shared, new Map([[probed.instanceId, now + 60_000]]));
    expect(cooldowns.get(unprobed.instanceId)).toBe(now + 60_000);
    expect(cooldowns.has(other.instanceId)).toBe(false);
  });
});

describe("rankPoolAccounts", () => {
  const rank = (accounts: ServerProvider[], preferred: string, reservations = new Map()) =>
    rankPoolAccounts({
      accounts,
      model: "gpt-6.1-sol",
      nowMs: now,
      preferred: ProviderInstanceId.make(preferred),
      reservations,
    }).map((provider) => provider.instanceId);

  it("ranks measured headroom ahead of unknown, stale, or unsupported usage", () => {
    const unknown = account("unknown", "cursor", null);
    const busy = account("busy", "cursor", [{ id: "apiPercentUsed", usedPercent: 80 }]);
    const light = account("light", "cursor", [{ id: "apiPercentUsed", usedPercent: 20 }]);
    expect(rank([unknown, busy, light], "unknown")).toEqual(["light", "busy", "unknown"]);
  });

  it("ranks stale readings by their last usage, after fresh ones and before none", () => {
    const old = "2026-09-03T09:00:00.000Z";
    const staleWindow = (instanceId: string, usedPercent: number) => {
      const stale = account(instanceId, "cursor", [{ id: "apiPercentUsed", usedPercent }]);
      return { ...stale, usageLimits: { ...stale.usageLimits!, checkedAt: old } };
    };
    const freshBusy = account("fresh", "cursor", [{ id: "apiPercentUsed", usedPercent: 95 }]);
    expect(
      rank(
        [
          account("unknown", "cursor", null),
          staleWindow("busy", 95),
          staleWindow("light", 5),
          freshBusy,
        ],
        "unknown",
      ),
    ).toEqual(["fresh", "light", "busy", "unknown"]);
  });

  it("keeps the preferred account on a tie and spreads simultaneous placements", () => {
    const a = account("a", "cursor", [{ id: "apiPercentUsed", usedPercent: 10 }]);
    const b = account("b", "cursor", [{ id: "apiPercentUsed", usedPercent: 10 }]);
    expect(rank([a, b], "b")).toEqual(["b", "a"]);
    expect(rank([a, b], "b", new Map([[accountQuotaScope(b)!, 1]]))).toEqual(["a", "b"]);
    const close = account("close", "cursor", [{ id: "apiPercentUsed", usedPercent: 13 }]);
    expect(rank([a, close], "a", new Map([[accountQuotaScope(a)!, 1]]))).toEqual(["close", "a"]);
  });

  it("never lets placements outweigh a wide headroom gap", () => {
    const light = account("light", "cursor", [{ id: "apiPercentUsed", usedPercent: 10 }]);
    const busy = account("busy", "cursor", [{ id: "apiPercentUsed", usedPercent: 60 }]);
    expect(rank([busy, light], "busy", new Map([[accountQuotaScope(light)!, 50]]))).toEqual([
      "light",
      "busy",
    ]);
  });
});

describe("isAccountSwitch", () => {
  const drivers: Record<string, string> = { codex: "codex", codex_work: "codex", claude: "claude" };
  const driverOf = (instanceId: ProviderInstanceId) =>
    drivers[instanceId] === undefined ? undefined : ProviderDriverKind.make(drivers[instanceId]);
  const isSwitch = (picked: string, current: string) =>
    isAccountSwitch({
      picked: ProviderInstanceId.make(picked),
      current: ProviderInstanceId.make(current),
      driverOf,
    });

  it("counts only a move to another account of the same driver", () => {
    expect(isSwitch("codex_work", "codex")).toBe(true);
    expect(isSwitch("codex", "codex_work")).toBe(false);
    expect(isSwitch("codex", "codex")).toBe(false);
    expect(isSwitch("claude", "codex")).toBe(false);
    expect(isSwitch("codex_gone", "codex")).toBe(false);
  });
});

describe("logical provider catalogs", () => {
  it("maps only multi-account driver instances to their logical default id", () => {
    expect(
      logicalInstanceIdFor(
        ProviderInstanceId.make("cursor_work"),
        ProviderDriverKind.make("cursor"),
      ),
    ).toBe("cursor");
    expect(
      logicalInstanceIdFor(
        ProviderInstanceId.make("claude_openrouter"),
        ProviderDriverKind.make("claudeAgent"),
      ),
    ).toBe("claude_openrouter");
  });

  it("unions account catalogs by slug and preserves model compatibility through aliases", () => {
    const first = account("antigravity", "antigravity", null, {
      models: [
        { slug: "gemini-4-neon", name: "Neon", isCustom: false, capabilities: null },
        { slug: "gemini-4-hydrogen", name: "Hydrogen", isCustom: false, capabilities: null },
      ],
    });
    const second = account("antigravity_work", "antigravity", null, {
      models: [
        {
          slug: "gemini-4-hydrogen",
          name: "Hydrogen",
          isCustom: false,
          aliases: ["hydrogen"],
          capabilities: null,
        },
        { slug: "gemini-4-argon", name: "Argon", isCustom: false, capabilities: null },
      ],
    });

    expect(unionProviderModelCatalog([first, second]).map((model) => model.slug)).toEqual([
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-argon",
    ]);
    expect(providerOffersModel(second, "hydrogen")).toBe(true);
    expect(providerOffersModel(second, "gemini-4-neon")).toBe(false);
  });
});
