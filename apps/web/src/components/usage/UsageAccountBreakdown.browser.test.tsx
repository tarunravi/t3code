import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { AccountTotals } from "@t3tools/shared/usageMerge";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const providersAtom = vi.hoisted(() => ({ current: null as unknown }));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom.current) as never,
    },
  };
});

import { UsageAccountBreakdown } from "./UsageAccountBreakdown";

const desk = EnvironmentId.make("desk");
const personal = ProviderInstanceId.make("antigravity");
const work = ProviderInstanceId.make("antigravity_work");

const provider = (instanceId: ProviderInstanceId, displayName: string): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-30T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

const totals = (
  instanceId: ProviderInstanceId,
  costUsd: number,
  totalTokens: number,
): AccountTotals => ({
  environmentId: desk,
  instanceId,
  provider: "antigravity",
  costUsd,
  totalTokens,
  costShare: costUsd / 10,
  tokenShare: totalTokens / 4_000,
});

describe("UsageAccountBreakdown", () => {
  it("names each account and ranks accounts by the shown metric", async () => {
    providersAtom.current = Atom.make<ReadonlyArray<ServerProvider> | null>([
      provider(personal, "Antigravity"),
      provider(work, "Antigravity - Work"),
    ]).pipe(Atom.keepAlive);
    const accounts = [totals(personal, 7, 1_000), totals(work, 3, 3_000)];
    await using screen = await render(
      <AppAtomRegistryProvider>
        <UsageAccountBreakdown
          accounts={accounts}
          metric="tokens"
          environmentLabels={null}
          figureClassName={() => ""}
        />
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByText("Antigravity - Work")).toBeVisible();
    const rows = screen.getByRole("row").elements().slice(1);
    expect(rows.map((row) => row.textContent?.includes("Work"))).toEqual([true, false]);
  });
});
