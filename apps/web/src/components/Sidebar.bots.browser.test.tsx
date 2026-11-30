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
