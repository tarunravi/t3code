import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

describe("UsageLimitsPooled multi-account drivers", () => {
  it("totals Cursor accounts, then gives each account its own block with its email", async () => {
    const cursor = (instanceId: string, email: string, usedPercent: number): ServerProvider => ({
      ...managedChatGpt(instanceId, "Cursor"),
      driver: ProviderDriverKind.make("cursor"),
      auth: { status: "authenticated", email },
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "apiPercentUsed",
            label: "API",
            kind: "monthly",
            usedPercent,
            resetsAt: "2026-11-01T00:00:00.000Z",
          },
        ],
      },
    });
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              cursor("cursor", "ada@example.com", 20),
              cursor("cursor_work", "grace@example.com", 60),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("All accounts · 2")).toBeVisible();
    const headings = screen.getByRole("heading", { level: 2 }).elements();
    expect(headings.map((heading) => heading.textContent?.includes("All accounts"))).toEqual([
      true,
      false,
      false,
    ]);
    expect(
      screen.getByRole("button", { name: "Toggle account email visibility" }).elements(),
    ).toHaveLength(2);
  });
});

describe("UsageLimitsPooled ACP Registry headings", () => {
  it("labels Devin by its instance displayName and falls back to ACP Registry when unnamed", async () => {
    const devin: ServerProvider = {
      ...managedChatGpt("acpRegistry_devin", "Devin"),
      driver: ProviderDriverKind.make("acpRegistry"),
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent: 25 }],
      },
    };
    const unnamed: ServerProvider = {
      ...managedChatGpt("acpRegistry_custom", ""),
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: undefined,
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent: 10 }],
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [devin, unnamed] },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByRole("heading", { name: "Devin" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "ACP Registry" })).toBeVisible();
  });
});
