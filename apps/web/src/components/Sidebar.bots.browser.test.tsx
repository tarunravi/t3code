import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { NewBotInput } from "@t3tools/bots/settings";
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
  emitDefaultModel,
  emitNewThread,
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

it("creates a bot from an empty sidebar with a Character Mode preset", async () => {
  const alpha = threadWithHistory("alpha", 1);
  const bots: Array<ReturnType<typeof fakeBot>> = [];
  using _environment = installFakeEnvironment([alpha], { bots });
  const requests: unknown[] = [];
  const fetchEnvironment = globalThis.fetch;
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== "/api/bots" || request.method !== "POST") {
      return fetchEnvironment(input, init);
    }
    const body = (await request.json()) as NewBotInput;
    requests.push(body);
    const bot = fakeBot({
      id: `bot-${body.name.toLowerCase()}`,
      name: body.name,
      threadId: `bot-chat-${body.name.toLowerCase()}`,
      characterMode: body.characterMode,
    });
    bots.push(bot);
    return Response.json({ bot }, { status: 201 });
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

  const section = screen.getByRole("region", { name: "Bots" });
  await expect.element(section.getByText("No bots yet")).toBeVisible();
  await expect.element(screen.getByText(alpha.title)).toBeVisible();
  await section.getByRole("button", { name: "New bot" }).click();
  const form = section.getByRole("form", { name: "New bot" });
  const mode = form.getByRole("switch", { name: "Character Mode" });
  const presets = form.getByRole("radiogroup", { name: "Character" });
  expect(presets.query()).toBeNull();

  const kai = { ...threadWithHistory("kai-main", 1), managedByBotId: "bot-kai" };
  bots.push(fakeBot({ id: "bot-kai", name: "Kai", threadId: kai.id }));
  await emitNewThread(kai);
  await expect.element(section.getByRole("button", { name: "Chat with Kai" })).toBeVisible();

  await mode.click();
  await expect.element(presets.getByRole("radio", { name: "Lumi" })).toBeVisible();
  await presets.getByRole("radio", { name: "Kai" }).click();
  await expect.element(form.getByRole("textbox", { name: "Bot name" })).toHaveValue("Kai");
  await mode.click();
  expect(presets.query()).toBeNull();
  await form.getByRole("textbox", { name: "Bot name" }).fill("Nova");
  await form.getByRole("button", { name: "Create bot" }).click();
  await expect.element(section.getByRole("button", { name: "Chat with Nova" })).toBeVisible();
  expect(requests[0]).toMatchObject({ name: "Nova", characterMode: false, character: "custom" });

  await section.getByRole("button", { name: "New bot" }).click();
  await mode.click();
  await presets.getByRole("radio", { name: "Lumi" }).click();
  await form.getByRole("button", { name: "Create bot" }).click();
  await expect.element(section.getByRole("button", { name: "Chat with Lumi" })).toBeVisible();
  expect(requests[1]).toMatchObject({ name: "Lumi", characterMode: true, character: "lumi" });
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

it("shows the effective bot model and links live helpers without app runs", async () => {
  const kai = threadWithHistory("bot-main:bot-kai", 1);
  const completed = {
    ...threadWithHistory("completed-review", 1),
    providerSubagentOf: kai.id,
  };
  const codex = ProviderInstanceId.make("codex");
  const bots = [
    {
      ...fakeBot({ id: "bot-kai", name: "Kai", threadId: kai.id, main: true }),
      effectiveModel: { instanceId: codex, model: "gpt-5.5" },
    },
  ];
  using _environment = installFakeEnvironment([kai, completed], { bots });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _auth = vi
    .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
    .mockResolvedValue({ status: "authenticated" });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${kai.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const section = screen.getByRole("region", { name: "Bots" });
  const row = section.getByRole("button", { name: "Chat with Kai" });
  await expect.element(row.getByText("GPT-5.5")).toBeVisible();
  expect(section.getByText(/active helpers?/).query()).toBeNull();
  expect(section.getByText(completed.title).query()).toBeNull();

  const helpers = ["Review changes", "Check tests", "Private task prompt", "Check history"].map(
    (title, index) => ({
      ...threadWithHistory(`helper-${index}`, 0),
      title,
      ...(index === 2 ? {} : { titleRenamed: true as const }),
      managedByBotId: "bot-kai",
      providerSubagentOf: kai.id,
    }),
  );
  for (const helper of helpers) await emitNewThread(helper);
  await emitNewThread(
    {
      ...kai,
      activeSubagents: helpers.map(({ id }) => ({ taskId: id, childThreadId: id })),
    },
    "running",
  );

  await expect.element(section.getByText("4 active helpers")).toBeVisible();
  await expect.element(section.getByText("+1 more")).toBeVisible();
  await expect
    .element(row)
    .toHaveAttribute("aria-description", "Uses default (GPT-5.5). 4 active helpers.");
  const review = section.getByRole("button", { name: "Review changes. Working." });
  expect(review.getByText("GPT-5.4").query()).toBeNull();
  expect(section.getByText("Private task prompt").query()).toBeNull();
  expect(section.getByText("Check history").query()).toBeNull();
  await review.click();
  await expect.element(review).toHaveAttribute("aria-current", "page");

  bots[0]!.effectiveModel = { instanceId: codex, model: "gpt-5.4" };
  await emitDefaultModel(bots[0]!.effectiveModel);
  await expect.element(row.getByText("GPT-5.4")).toBeVisible();

  await emitNewThread({ ...kai, activeSubagents: [] }, "running");
  await vi.waitFor(() => expect(section.getByText("4 active helpers").query()).toBeNull());
});
