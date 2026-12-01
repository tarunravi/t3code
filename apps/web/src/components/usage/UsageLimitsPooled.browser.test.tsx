import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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
  it("shows one Cursor summary with account details in its segments", async () => {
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
    expect(screen.getByRole("heading", { level: 2 }).elements()).toHaveLength(1);
    await expect.element(screen.getByText("60%", { exact: true })).toBeVisible();

    for (const [initials, remaining, email] of [
      ["AE", 80, "ada@example.com"],
      ["GE", 40, "grace@example.com"],
    ] as const) {
      await screen
        .getByRole("button", { name: new RegExp(`^${initials}: ${remaining}% left`) })
        .click();
      const reveal = page.getByRole("button", { name: "Toggle account email visibility" });
      await reveal.click();
      await expect.element(reveal).toHaveTextContent(email);
      await userEvent.keyboard("{Escape}");
      await expect.element(reveal).not.toBeInTheDocument();
    }
  });

  it("shows a readable Antigravity account and a separate card for an expired sign-in", async () => {
    const primary: ServerProvider = {
      ...managedChatGpt("antigravity", "Antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [{ id: "gemini-5h", label: "Gemini · 5-hour", kind: "session", usedPercent: 10 }],
      },
    };
    const expiredMessage =
      "Antigravity's saved sign-in has expired. Start an Antigravity turn to renew it, then refresh limits.";
    const secondary: ServerProvider = {
      ...primary,
      instanceId: ProviderInstanceId.make("antigravity_account-2"),
      displayName: "Account 2",
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed", message: expiredMessage },
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [primary, secondary] },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    const primaryHeading = screen.getByRole("heading", { name: "Antigravity Primary account" });
    const expiredHeading = screen.getByRole("heading", { name: "Antigravity Account 2" });
    await expect.element(primaryHeading).toBeVisible();
    await expect.element(expiredHeading).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /90% left/ })).toBeVisible();
    const notice = screen.getByRole("alert");
    await expect.element(notice).toHaveTextContent(expiredMessage);
    expect(notice.element().closest("section")).toBe(expiredHeading.element().closest("section"));
    expect(primaryHeading.element().closest("section")?.nextElementSibling).toBe(
      expiredHeading.element().closest("section"),
    );
    await expect.element(screen.getByText(/^All accounts/)).not.toBeInTheDocument();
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
