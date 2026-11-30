import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import * as primaryAuth from "~/environments/primary/auth";
import { getRouter } from "~/router";
import { fakeBot } from "../../test/fakeBots";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("lists bot threads only as bot rows, hides bot projects, and opening a bot leaves the thread list alone", async () => {
  const alpha = threadWithHistory("alpha", 1);
  const beta = threadWithHistory("beta", 1);
  const lumi = { ...threadWithHistory("lumi-main", 1), managedByBotId: "bot-lumi" };
  // A bot's main thread from before `managedByBotId`, named the way the server names it.
  const kai = threadWithHistory("bot-main:bot-kai", 1);
  using _environment = installFakeEnvironment([alpha, lumi, beta, kai], {
    extraProjects: [{ id: "bot-project:bot-lumi" as never, title: "Lumi Home" }],
    bots: [
      fakeBot({ id: "bot-lumi", name: "Lumi", threadId: lumi.id, main: true }),
      fakeBot({ id: "bot-kai", name: "Kai", threadId: kai.id, shape: "squircle", color: "orange" }),
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const bots = screen.getByRole("region", { name: "Bots" });
  await expect.element(bots.getByRole("button", { name: "Chat with Lumi" })).toBeVisible();
  await expect.element(bots.getByRole("button", { name: "Chat with Kai" })).toBeVisible();
  await expect.element(screen.getByText(alpha.title)).toBeVisible();
  await expect.element(screen.getByText(beta.title)).toBeVisible();
  expect(screen.getByText(lumi.title).query()).toBeNull();
  expect(screen.getByText(kai.title).query()).toBeNull();
  // A bot's own project is never listed.
  expect(screen.getByText("Lumi Home").query()).toBeNull();
  // The bot section has no thread filter and no extra thread per bot.
  expect(screen.getByRole("button", { name: "All threads" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /New thread with/ }).query()).toBeNull();

  // Search finds the user's threads, never a bot's.
  const search = screen.getByRole("combobox", { name: "Search threads" });
  await userEvent.fill(search, "Thread");
  const results = screen.getByRole("listbox", { name: "Thread search results" });
  await expect.element(results.getByRole("option")).toHaveLength(2);
  expect(results.getByRole("option", { name: /lumi-main|bot-main/ }).query()).toBeNull();
  await userEvent.fill(search, "lumi-main");
  await vi.waitFor(() => {
    expect(results.getByRole("option").query()).toBeNull();
  });
  await userEvent.fill(search, "");

  await bots.getByRole("button", { name: "Chat with Lumi" }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lumi.id}`);
  });
  await expect
    .element(bots.getByRole("button", { name: "Chat with Lumi" }))
    .toHaveAttribute("aria-current", "page");
  // Opening a bot neither narrows nor replaces the thread list.
  await expect.element(screen.getByText(alpha.title)).toBeVisible();
  await expect.element(screen.getByText(beta.title)).toBeVisible();
  expect(screen.getByText(lumi.title).query()).toBeNull();
});

it("heads the bots and the threads like the Settled shelf, with no divider between them", async () => {
  const alpha = threadWithHistory("alpha", 1);
  const lumi = { ...threadWithHistory("lumi-main", 1), managedByBotId: "bot-lumi" };
  const done = { ...threadWithHistory("done", 1), olderSettled: true as const };
  using _environment = installFakeEnvironment([alpha, lumi, done], {
    bots: [fakeBot({ id: "bot-lumi", name: "Lumi", threadId: lumi.id, main: true })],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  const botsHeader = screen.getByTestId("sidebar-bots-toggle");
  const threadsHeader = screen.getByTestId("sidebar-threads-toggle");
  await expect.element(botsHeader).toBeVisible();
  await expect.element(threadsHeader).toBeVisible();
  expect(botsHeader.element().textContent).toBe("Bots1");
  expect(threadsHeader.element().textContent).toMatch(/^Threads\d+$/);
  expect(botsHeader.element().querySelector(".tabular-nums")?.textContent).toBe("1");
  expect(threadsHeader.element().querySelector(".tabular-nums")?.textContent).toMatch(/^\d+$/);
  await expect.element(screen.getByText(alpha.title)).toBeVisible();

  // Both headers are the shared section header, so they match Settled and Working.
  const look = (element: Element) => {
    const style = getComputedStyle(element);
    return [style.fontSize, style.fontWeight, style.color, style.height, style.paddingLeft];
  };
  expect(look(threadsHeader.element())).toEqual(look(botsHeader.element()));
  const settled = screen.getByTestId("sidebar-settled-shelf-toggle").query();
  if (settled !== null) expect(look(settled)).toEqual(look(botsHeader.element()));
  const box = (element: Element) => element.getBoundingClientRect();
  expect(box(threadsHeader.element()).left).toBe(box(botsHeader.element()).left);
  expect(box(threadsHeader.element()).right).toBe(box(botsHeader.element()).right);

  // No rule under the bots, and the Threads header sits right below the last bot row.
  const section = screen.getByRole("region", { name: "Bots" }).element();
  expect(getComputedStyle(section).borderBottomWidth).toBe("0px");
  const lastBot = screen.getByRole("button", { name: "Chat with Lumi" }).element();
  expect(box(threadsHeader.element()).top - box(lastBot).bottom).toBeLessThan(10);

  // Collapsing Threads hides the list; the bots stay.
  await threadsHeader.click();
  await expect.element(threadsHeader).toHaveAttribute("aria-expanded", "false");
  await vi.waitFor(() => expect(screen.getByText(alpha.title).query()).toBeNull());
  await expect.element(screen.getByRole("button", { name: "Chat with Lumi" })).toBeVisible();
  await threadsHeader.click();
  await expect.element(screen.getByText(alpha.title)).toBeVisible();

  await botsHeader.click();
  await expect.element(botsHeader).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Chat with Lumi" }).query()).toBeNull();
  await botsHeader.click();
});
