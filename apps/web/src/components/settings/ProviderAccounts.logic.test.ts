import {
  isAccountPoolEnabled,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  accountPoolPatch,
  newProviderAccount,
  providerAccounts,
  routesClearedFor,
} from "./ProviderAccounts.logic";

const model = (slug: string, name: string): ServerProviderModel => ({
  slug,
  name,
  isCustom: false,
  capabilities: null,
});
const provider = (overrides: Partial<ServerProvider>): ServerProvider => ({
  instanceId: ProviderInstanceId.make("antigravity"),
  driver: ProviderDriverKind.make("antigravity"),
  displayName: "Antigravity",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-28T00:00:00.000Z",
  models: [model("gemini-4-neon", "Gemini Neon"), model("gemini-4-hydrogen", "Gemini Hydrogen")],
  slashCommands: [],
  skills: [],
  ...overrides,
});
const personal = provider({ auth: { status: "authenticated", email: "me@gmail.com" } });
const work = provider({
  instanceId: ProviderInstanceId.make("antigravity_work"),
  displayName: "Work",
  auth: { status: "authenticated", email: "me@work.example" },
  models: [model("gemini-4-hydrogen", "Gemini Hydrogen"), model("gemini-4-argon", "Gemini Argon")],
});

const antigravity = ProviderDriverKind.make("antigravity");

describe("providerAccounts", () => {
  it("lists the driver's accounts, bills only from enabled ones, and lists every model once", () => {
    const off = provider({
      instanceId: ProviderInstanceId.make("off"),
      displayName: "Old",
      enabled: false,
    });
    const { accounts, billable, models } = providerAccounts(
      antigravity,
      [
        personal,
        work,
        off,
        provider({
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
        }),
      ],
      { "gemini-4-hydrogen": work.instanceId },
      new Set(),
    );
    expect(accounts.map((account) => account.instanceId)).toEqual([
      personal.instanceId,
      work.instanceId,
      off.instanceId,
    ]);
    expect(billable).toEqual([
      {
        instanceId: personal.instanceId,
        label: "Antigravity",
        email: "me@gmail.com",
        authStatus: "authenticated",
        enabled: true,
        isDefault: true,
      },
      {
        instanceId: work.instanceId,
        label: "Work",
        email: "me@work.example",
        authStatus: "authenticated",
        enabled: true,
        isDefault: false,
      },
    ]);
    expect(
      models.map((entry) => [
        entry.slug,
        entry.name,
        entry.instanceId,
        entry.accounts.map((account) => [account.instanceId, account.compatible]),
      ]),
    ).toEqual([
      [
        "gemini-4-neon",
        "Gemini Neon",
        null,
        [
          [personal.instanceId, true],
          [work.instanceId, false],
        ],
      ],
      [
        "gemini-4-hydrogen",
        "Gemini Hydrogen",
        work.instanceId,
        [
          [personal.instanceId, true],
          [work.instanceId, true],
        ],
      ],
      [
        "gemini-4-argon",
        "Gemini Argon",
        null,
        [
          [personal.instanceId, false],
          [work.instanceId, true],
        ],
      ],
    ]);
  });

  it("offers a model only the accounts whose catalog lists it, keeping its current pin", () => {
    const { models } = providerAccounts(
      antigravity,
      [personal, work],
      { "gemini-4-neon": work.instanceId },
      new Set(),
    );
    expect(
      models
        .find((entry) => entry.slug === "gemini-4-neon")
        ?.accounts.map((a) => [a.instanceId, a.compatible]),
    ).toEqual([
      [personal.instanceId, true],
      [work.instanceId, true],
    ]);
    expect(
      models
        .find((entry) => entry.slug === "gemini-4-argon")
        ?.accounts.map((a) => [a.instanceId, a.compatible]),
    ).toEqual([
      [personal.instanceId, false],
      [work.instanceId, true],
    ]);
  });

  it("tells apart accounts whose instances share a name", () => {
    const { accounts } = providerAccounts(
      antigravity,
      [personal, { ...work, displayName: "Antigravity" }],
      {},
      new Set(),
    );
    expect(accounts.map((account) => account.label)).toEqual([
      "Antigravity (antigravity)",
      "Antigravity (antigravity_work)",
    ]);
  });

  it("omits hidden and unreported models while keeping custom models and visible pins", () => {
    const custom = { ...model("custom", "Custom"), isCustom: true };
    const { models, hasReportedModels } = providerAccounts(
      antigravity,
      [{ ...personal, models: [...personal.models, custom] }, work],
      {
        "gemini-4-neon": work.instanceId,
        "gemini-4-hydrogen": ProviderInstanceId.make("removed"),
        "gemini-4-carbon": personal.instanceId,
        custom: personal.instanceId,
      },
      new Set(["gemini-4-neon", "custom"]),
    );
    expect(hasReportedModels).toBe(true);
    expect(models.map(({ slug, instanceId }) => [slug, instanceId])).toEqual([
      ["gemini-4-hydrogen", null],
      ["custom", personal.instanceId],
      ["gemini-4-argon", null],
    ]);
  });
});

describe("newProviderAccount", () => {
  it("names the account after the driver and picks an id no instance has", () => {
    expect(
      newProviderAccount(antigravity, "Antigravity", " Work ", new Set(["antigravity"])),
    ).toEqual({ instanceId: "antigravity_work", displayName: "Antigravity - Work" });
    expect(
      newProviderAccount(
        ProviderDriverKind.make("cursor"),
        "Cursor",
        "Work",
        new Set(["cursor_work", "cursor_work_2"]),
      ).instanceId,
    ).toBe("cursor_work_3");
    expect(newProviderAccount(antigravity, "Antigravity", "日本", new Set()).instanceId).toBe(
      "antigravity_account",
    );
  });
});

describe("routesClearedFor", () => {
  it("returns only the models pinned to the removed account to all accounts", () => {
    const work = ProviderInstanceId.make("antigravity_work");
    const routes = {
      "gemini-4-neon": work,
      "gemini-4-hydrogen": ProviderInstanceId.make("antigravity"),
      "gemini-4-flash": work,
    };
    expect(routesClearedFor(routes, work)).toEqual({
      "gemini-4-neon": null,
      "gemini-4-flash": null,
    });
    expect(routesClearedFor(routes, ProviderInstanceId.make("antigravity_side"))).toEqual({});
  });
});

describe("accountPoolPatch", () => {
  const cursor = ProviderDriverKind.make("cursor");
  const codex = ProviderDriverKind.make("codex");

  it("stores only a departure from the driver's default, and null to return to it", () => {
    expect(accountPoolPatch(cursor, false)).toEqual({ cursor: false });
    expect(accountPoolPatch(cursor, true)).toEqual({ cursor: null });
    expect(accountPoolPatch(codex, true)).toEqual({ codex: true });
    expect(accountPoolPatch(codex, false)).toEqual({ codex: null });
  });

  it("round-trips through the effective setting", () => {
    for (const driver of [cursor, codex]) {
      for (const enabled of [true, false]) {
        const accountPools = Object.fromEntries(
          Object.entries(accountPoolPatch(driver, enabled)).filter(([, value]) => value !== null),
        ) as Record<ProviderDriverKind, boolean>;
        expect(isAccountPoolEnabled({ accountPools }, driver)).toBe(enabled);
      }
    }
  });
});
