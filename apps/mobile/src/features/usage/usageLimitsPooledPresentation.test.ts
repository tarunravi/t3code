import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { collectLimitNotices } from "@t3tools/shared/usageLimitsCopy";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  antigravityPoolInsertIndex,
  antigravityProbeFailureSections,
  isAntigravityProbeFailure,
  limitAccountDisplayName,
  limitAccountInstanceId,
  poolHeadingParts,
  visibleUsageLimitPools,
} from "./usageLimitsPooledPresentation";

const CHECKED_AT = "2026-12-01T12:00:00Z";
const NOW = Date.parse(CHECKED_AT);

function makeProvider(
  driver: string,
  instanceId: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName: undefined,
    enabled: true,
    installed: true,
    availability: "available",
    auth: { status: "authenticated" },
    models: [],
    ...overrides,
  } as unknown as ServerProvider;
}

function makePresentations(
  entries: ReadonlyArray<readonly [string, string, readonly ServerProvider[]]>,
): LimitPresentations {
  return new Map(
    entries.map(([id, label, providers]) => [
      EnvironmentId.make(id),
      {
        entry: { target: { label } },
        serverConfig: { providers },
      },
    ]),
  );
}

describe("usageLimitsPooledPresentation", () => {
  it("collapses multiple Cursor accounts into one logical summary pool with per-account segments", () => {
    const first = makeProvider("cursor", "cursor", {
      displayName: "Cursor",
      auth: { status: "authenticated", email: "ada@example.com" },
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [{ id: "totalPercentUsed", label: "Overall", kind: "monthly", usedPercent: 20 }],
      },
    });
    const second = makeProvider("cursor", "cursor_work", {
      displayName: "Cursor",
      auth: { status: "authenticated", email: "grace@example.com" },
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [{ id: "totalPercentUsed", label: "Overall", kind: "monthly", usedPercent: 60 }],
      },
    });
    const presentations = makePresentations([["desk", "Desk", [first, second]]]);

    const allPools = collectLimitPools(collectLimitAccounts(presentations), NOW);
    const visible = visibleUsageLimitPools(allPools);

    expect(allPools.length).toBeGreaterThan(1);
    expect(visible).toHaveLength(1);
    expect(visible[0]?.summary).toBe(true);
    expect(visible[0]?.accounts).toHaveLength(2);
    expect(visible[0]?.windows[0]?.remainingPercent).toBe(60);
    expect(
      poolHeadingParts(
        {
          driver: visible[0]!.driver,
          displayName: visible[0]!.account?.displayName,
          email: visible[0]!.account?.email,
          summaryCount: visible[0]!.summary ? visible[0]!.accounts.length : undefined,
        },
        m,
      ),
    ).toEqual({
      label: "Cursor",
      accountLabel: null,
      email: undefined,
      summaryCount: 2,
    });
  });

  it("keeps a single Cursor account as an individual pool without a summary count", () => {
    const only = makeProvider("cursor", "cursor", {
      displayName: "Cursor",
      auth: { status: "authenticated", email: "ada@example.com" },
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [{ id: "totalPercentUsed", label: "Overall", kind: "monthly", usedPercent: 25 }],
      },
    });
    const presentations = makePresentations([["desk", "Desk", [only]]]);

    const visible = visibleUsageLimitPools(
      collectLimitPools(collectLimitAccounts(presentations), NOW),
    );

    expect(visible).toHaveLength(1);
    expect(visible[0]?.summary).toBe(false);
    expect(visible[0]?.account?.email).toBe("ada@example.com");
  });

  it("labels primary Antigravity account and places expired secondary accounts in adjacent alert sections", () => {
    const expiredMessage =
      "Antigravity's saved sign-in has expired. Start an Antigravity turn to renew it, then refresh limits.";
    const primary = makeProvider("antigravity", "antigravity", {
      displayName: "Antigravity",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [{ id: "gemini-5h", label: "Gemini · 5-hour", kind: "session", usedPercent: 10 }],
      },
    });
    const secondary = makeProvider("antigravity", "antigravity_account-2", {
      displayName: "Account 2",
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "probeFailed", message: expiredMessage },
      },
    });
    const presentations = makePresentations([["desk", "Desk", [primary, secondary]]]);

    const pools = visibleUsageLimitPools(
      collectLimitPools(collectLimitAccounts(presentations), NOW),
    );
    const antigravityNotices = antigravityProbeFailureSections(presentations, m);
    const remainingNotices = collectLimitNotices(
      presentations,
      m,
      (provider) => !isAntigravityProbeFailure(provider),
    );

    expect(pools).toHaveLength(1);
    expect(pools[0]?.summary).toBe(false);
    const primaryAccount = pools[0]!.account!;
    expect(
      poolHeadingParts(
        {
          driver: pools[0]!.driver,
          displayName: primaryAccount.displayName,
          email: primaryAccount.email,
          instanceId: limitAccountInstanceId(primaryAccount),
        },
        m,
      ),
    ).toEqual({
      label: "Antigravity",
      accountLabel: "Primary account",
      email: undefined,
      summaryCount: undefined,
    });
    expect(limitAccountDisplayName({ ...primaryAccount, displayName: null }, m)).toBe(
      "Primary account",
    );

    expect(antigravityPoolInsertIndex(pools)).toBe(1);
    expect(antigravityNotices).toEqual([
      {
        key: "notice:desk:antigravity_account-2",
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Account 2",
        email: undefined,
        instanceId: "antigravity_account-2",
        notice: expiredMessage,
      },
    ]);
    expect(remainingNotices).toEqual([]);
  });

  it("prefixes Antigravity probe failure notices with environment label when multiple environments are selected", () => {
    const expiredMessage = "Antigravity's saved sign-in has expired.";
    const deskProvider = makeProvider("antigravity", "antigravity", {
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "probeFailed", message: expiredMessage },
      },
    });
    const presentations = makePresentations([
      ["desk", "Desk", [deskProvider]],
      ["lab", "Lab", []],
    ]);

    const sections = antigravityProbeFailureSections(presentations, m);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.notice).toBe(`Desk · ${expiredMessage}`);
    expect(
      poolHeadingParts(
        {
          driver: sections[0]!.driver,
          displayName: sections[0]!.displayName,
          email: sections[0]!.email,
          instanceId: sections[0]!.instanceId,
        },
        m,
      ),
    ).toEqual({
      label: "Antigravity",
      accountLabel: "Primary account",
      email: undefined,
      summaryCount: undefined,
    });
  });
});
