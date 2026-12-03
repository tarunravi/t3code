import { describe, expect, it } from "vite-plus/test";

import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";

import {
  accountPoolPatch,
  accountUsageRemainingPercent,
  createProviderAccount,
  providerAccountListEntries,
  providerAccounts,
  toggleProviderAccountEnabled,
} from "./providerAccountGroups";

const codex = ProviderDriverKind.make("codex");
const personalId = ProviderInstanceId.make("codex");
const workId = ProviderInstanceId.make("codex_work");

function provider(
  instanceId: ProviderInstanceId,
  models: ReadonlyArray<{ slug: string; name: string; aliases?: ReadonlyArray<string> }>,
  overrides: Record<string, unknown> = {},
): ServerProvider {
  return {
    instanceId,
    driver: codex,
    enabled: true,
    installed: true,
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    models: models.map((model) => ({ ...model, capabilities: null })),
    ...overrides,
  } as unknown as ServerProvider;
}

describe("providerAccounts", () => {
  it("deduplicates account labels and routes models only to compatible enabled accounts", () => {
    const personal = provider(personalId, [
      { slug: "shared", name: "Shared" },
      { slug: "personal-only", name: "Personal Only" },
    ]);
    const work = provider(workId, [{ slug: "alias", name: "Shared", aliases: ["shared"] }], {
      displayName: `${personalId}`,
    });

    const result = providerAccounts(codex, [personal, work], { shared: workId }, new Set());

    expect(result.accounts.map((account) => account.label)).toEqual([
      `${personalId} (${personalId})`,
      `${personalId} (${workId})`,
    ]);
    expect(result.models.find((model) => model.slug === "shared")).toMatchObject({
      instanceId: workId,
      accounts: [
        expect.objectContaining({ instanceId: personalId }),
        expect.objectContaining({ instanceId: workId }),
      ],
    });
    expect(result.models.find((model) => model.slug === "personal-only")?.accounts).toEqual([
      expect.objectContaining({ instanceId: personalId, compatible: true }),
      expect.objectContaining({ instanceId: workId, compatible: false }),
    ]);
  });

  it("omits hidden and unreported models and restores a pin when its model is shown", () => {
    const personal = provider(personalId, [{ slug: "shared", name: "Shared" }]);
    const work = provider(workId, personal.models);
    const routes = { shared: workId, removed: workId };
    const hidden = providerAccounts(codex, [personal, work], routes, new Set(["shared"]));
    expect(hidden.hasReportedModels).toBe(true);
    expect(hidden.models).toEqual([]);

    const shown = providerAccounts(codex, [personal, work], routes, new Set());
    expect(shown.models).toEqual([expect.objectContaining({ slug: "shared", instanceId: workId })]);
  });
});

describe("createProviderAccount", () => {
  it("derives a unique account id and display name", () => {
    expect(createProviderAccount(codex, "Codex", "Work", new Set(["codex", "codex_work"]))).toEqual(
      {
        operation: "create",
        instanceId: "codex_work_2",
        instance: {
          driver: codex,
          enabled: true,
          displayName: "Codex - Work",
          config: { enabled: true, setupMode: "managed" },
        },
      },
    );
  });

  it("uses a nonempty fallback id for names that do not slugify", () => {
    const mutation = createProviderAccount(codex, "Codex", "!!!", new Set());
    expect(mutation.operation).toBe("create");
    if (mutation.operation !== "create") return;
    expect(mutation.instanceId).toBe("codex_account");
    expect(mutation.instance.displayName).toBe("Codex - !!!");
  });
});

describe("providerAccountListEntries", () => {
  it("collapses each multi-account driver at its first account's position", () => {
    const claude = {
      ...provider(ProviderInstanceId.make("claudeAgent"), []),
      driver: "claudeAgent",
    } as unknown as ServerProvider;
    const entries = providerAccountListEntries([
      provider(personalId, []),
      claude,
      provider(workId, []),
    ]);

    expect(entries.map((entry) => entry.type)).toEqual(["driver", "single"]);
    expect(entries[0]).toMatchObject({
      driver: codex,
      providers: [
        expect.objectContaining({ instanceId: personalId }),
        expect.objectContaining({ instanceId: workId }),
      ],
    });
    expect(entries[1]).toMatchObject({ provider: claude });
  });
});

describe("accountPoolPatch", () => {
  it("clears opt-in defaults and stores non-default values", () => {
    expect(accountPoolPatch(codex, false)).toEqual({ codex: null });
    expect(accountPoolPatch(codex, true)).toEqual({ codex: true });
  });
});

describe("accountUsageRemainingPercent", () => {
  it("reports the most spent active window as remaining percent", () => {
    const now = Date.parse("2026-01-02T12:00:00Z");
    const limited = provider(personalId, [], {
      usageLimits: {
        checkedAt: "2026-01-02T12:00:00Z",
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Session",
            usedPercent: 20,
            resetsAt: "2026-01-02T13:00:00Z",
          },
          {
            id: "weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 65,
            resetsAt: "2026-01-04T00:00:00Z",
          },
          {
            id: "expired",
            kind: "other",
            label: "Expired",
            usedPercent: 100,
            resetsAt: "2026-01-02T11:00:00Z",
          },
        ],
      },
    });

    expect(accountUsageRemainingPercent(limited, now)).toBe(35);
  });

  it("omits missing and unavailable readings", () => {
    expect(
      accountUsageRemainingPercent(provider(personalId, []), Date.parse("2026-01-02T12:00:00Z")),
    ).toBeNull();
    const unavailable = provider(personalId, [], {
      usageLimits: {
        checkedAt: "2026-01-02T12:00:00Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    expect(
      accountUsageRemainingPercent(unavailable, Date.parse("2026-01-02T12:00:00Z")),
    ).toBeNull();
  });
});

describe("toggleProviderAccountEnabled", () => {
  it("preserves existing instance config when toggling an account on or off", () => {
    expect(
      toggleProviderAccountEnabled(codex, workId, false, {
        driver: codex,
        enabled: true,
        displayName: "Codex - Work",
        accentColor: "#3366ff",
        config: { enabled: true, setupMode: "managed" },
      }),
    ).toEqual({
      operation: "upsert",
      instanceId: workId,
      instance: {
        driver: codex,
        enabled: false,
        displayName: "Codex - Work",
        accentColor: "#3366ff",
        config: { enabled: true, setupMode: "managed" },
      },
    });
  });

  it("creates an upsert with driver and enabled state when no instance config exists yet", () => {
    expect(toggleProviderAccountEnabled(codex, personalId, false)).toEqual({
      operation: "upsert",
      instanceId: personalId,
      instance: {
        driver: codex,
        enabled: false,
      },
    });
  });
});
