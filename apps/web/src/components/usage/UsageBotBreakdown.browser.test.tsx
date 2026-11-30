import { BotId, EnvironmentId } from "@t3tools/contracts";
import type { BotTotals } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import type { BotCard } from "../bots/botRegistry";
import { UsageBotBreakdown } from "./UsageBotBreakdown";

const desk = EnvironmentId.make("desk");
const lumi = BotId.make("bot-lumi");
const ghost = BotId.make("bot-ghost");

const card = (id: string, name: string): BotCard => ({
  id,
  handle: name.toLowerCase(),
  name,
  main: false,
  character: "custom",
  threadId: null,
  characterState: "idle",
  modelPath: null,
  coreScriptUrl: null,
  sealed: false,
  dailyTokenCap: null,
  shape: "hex",
  color: "blue",
});

const totals = (botId: BotId | null, costUsd: number, totalTokens: number): BotTotals => ({
  environmentId: botId === null ? null : desk,
  botId,
  costUsd,
  totalTokens,
  costShare: costUsd / 10,
  tokenShare: totalTokens / 4_000,
});

describe("UsageBotBreakdown", () => {
  it("names each bot with its mascot, keeps a non-bot row, and ranks by the shown metric", async () => {
    await using screen = await render(
      <UsageBotBreakdown
        bots={[totals(null, 6, 500), totals(lumi, 3, 3_000), totals(ghost, 1, 500)]}
        cards={[card(lumi, "Lumi")]}
        metric="tokens"
        environmentLabels={null}
        figureClassName=""
      />,
    );

    await expect.element(screen.getByText("Lumi")).toBeVisible();
    await expect.element(screen.getByText("Not a bot")).toBeVisible();
    const rows = screen.getByRole("row").elements().slice(1);
    expect(rows.map((row) => row.textContent?.includes("Lumi"))).toEqual([true, false, false]);
    expect(rows[0]?.querySelector("[data-bot-mascot]")).not.toBeNull();
    // A bot this client does not know still shows, by id and without a mascot.
    const unknown = rows.find((row) => row.textContent?.includes(ghost));
    expect(unknown?.querySelector("[data-bot-mascot]")).toBeNull();
  });
});
