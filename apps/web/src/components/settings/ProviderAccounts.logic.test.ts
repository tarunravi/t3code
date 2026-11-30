import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { newProviderAccount, providerAccounts, routesClearedFor } from "./ProviderAccounts.logic";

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
    expect(models).toEqual([
      { slug: "gemini-4-neon", name: "Gemini Neon", instanceId: null },
      { slug: "gemini-4-hydrogen", name: "Gemini Hydrogen", instanceId: work.instanceId },
      { slug: "gemini-4-argon", name: "Gemini Argon", instanceId: null },
    ]);
  });

  it("tells apart accounts whose instances share a name", () => {
    const { accounts } = providerAccounts(
      antigravity,
      [personal, { ...work, displayName: "Antigravity" }],
      {},
    );
    expect(accounts.map((account) => account.label)).toEqual([
      "Antigravity (antigravity)",
      "Antigravity (antigravity_work)",
    ]);
  });

  it("keeps a stale pin visible and shows a pin to a missing account as all accounts", () => {
    const { models } = providerAccounts(antigravity, [personal], {
      "gemini-4-carbon": personal.instanceId,
      "gemini-4-neon": ProviderInstanceId.make("removed"),
    });
    expect(models.slice(-1)).toEqual([
      { slug: "gemini-4-carbon", name: "gemini-4-carbon", instanceId: personal.instanceId },
    ]);
    expect(models.find((entry) => entry.slug === "gemini-4-neon")?.instanceId).toBeNull();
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
