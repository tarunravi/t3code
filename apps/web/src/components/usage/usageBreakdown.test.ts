import { enumerateHourStarts, formatHourShort, makeWindow } from "@t3tools/shared/usageFormat";
import type { AccountTotals, BotTotals, ModelTotals } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import { BotId, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";

import {
  availableBreakdowns,
  breakdownHourLabel,
  cacheHitRate,
  costPerMillionTokens,
  shownBreakdown,
} from "./usageBreakdown";

const model = (
  name: string,
  totalTokens: number,
  costUsd: number,
  overrides: Partial<ModelTotals> = {},
): ModelTotals => ({
  model: name,
  provider: "codex",
  costUsd,
  totalTokens,
  tokens: {
    uncachedInputTokens: totalTokens,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  },
  records: 1,
  unpricedRecords: 0,
  unpricedTokens: 0,
  costShare: 0,
  tokenShare: 0,
  ...overrides,
});

describe("model rates", () => {
  it("counts cache writes as misses and leaves unpriced tokens out of $/1M", () => {
    const mixed = model("mixed", 4_000_000, 6, {
      tokens: {
        uncachedInputTokens: 1_000_000,
        cachedInputTokens: 1_000_000,
        cacheCreationTokens: 2_000_000,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      records: 4,
      unpricedRecords: 1,
      unpricedTokens: 1_000_000,
    });

    expect(cacheHitRate(mixed)).toBe(0.25);
    expect(costPerMillionTokens(mixed)).toBe(2);
    expect(costPerMillionTokens({ ...mixed, unpricedRecords: 4 })).toBeNull();
  });
});

describe("breakdownHourLabel", () => {
  it("dates the repeated wall hour on either side of a spring-forward day", () => {
    const window = {
      ...makeWindow(1, new Date("2026-03-08T14:30:00Z"), "hour"),
      timeZone: "America/New_York",
    };
    const hours = enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "");
    const first = hours[0] ?? "";
    const last = hours.at(-1) ?? "";
    expect([first, last]).toEqual(["2026-03-07T14:30:00.000Z", "2026-03-08T13:30:00.000Z"]);

    expect(breakdownHourLabel(first, hours, window.timeZone, true)).toBe("Mar 7, 9 AM");
    expect(breakdownHourLabel(last, hours, window.timeZone, true)).toBe("Mar 8, 9 AM");
    expect(breakdownHourLabel(hours[1] ?? "", hours, window.timeZone, true)).toBe("10 AM");
  });

  it("keeps hour-only labels when the window's ends differ", () => {
    const window = {
      ...makeWindow(1, new Date("2026-03-10T14:30:00Z"), "hour"),
      timeZone: "America/New_York",
    };
    const hours = enumerateHourStarts(window.sinceTime ?? "", window.untilTime ?? "");
    expect(hours.map((hour) => breakdownHourLabel(hour, hours, window.timeZone, true))).toEqual(
      hours.map((hour) => formatHourShort(hour, window.timeZone, true)),
    );
  });
});

describe("availableBreakdowns", () => {
  const share = { costUsd: 1, totalTokens: 1, costShare: 0.5, tokenShare: 0.5 };
  const notABot: BotTotals = { environmentId: null, botId: null, ...share };
  const lumi: BotTotals = {
    environmentId: EnvironmentId.make("desk"),
    botId: BotId.make("lumi"),
    ...share,
  };
  const account: AccountTotals = {
    environmentId: EnvironmentId.make("desk"),
    instanceId: ProviderInstanceId.make("antigravity"),
    provider: "antigravity",
    ...share,
  };

  it("offers the Bot tab only when some bot spent usage", () => {
    expect(availableBreakdowns({ accounts: [], bots: [] })).toEqual(["model", "time"]);
    expect(availableBreakdowns({ accounts: [], bots: [notABot] })).toEqual(["model", "time"]);
    expect(availableBreakdowns({ accounts: [account], bots: [notABot, lumi] })).toEqual([
      "model",
      "account",
      "bot",
      "time",
    ]);
  });

  it("falls back to the model view when the chosen tab has no rows", () => {
    expect(shownBreakdown("bot", ["model", "bot", "time"])).toBe("bot");
    expect(shownBreakdown("bot", ["model", "time"])).toBe("model");
  });
});
