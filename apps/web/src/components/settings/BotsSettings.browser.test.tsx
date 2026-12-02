import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import type { BotCard } from "../bots/botRegistry";
import { render } from "../../../test/render";
import { BotsSettings } from "./BotsSettings";

const codex = { instanceId: "codex", model: "gpt-5.4" };
const opus = { instanceId: "claudeAgent", model: "claude-opus-4-6" };

const provider = (instanceId: string, models: ReadonlyArray<{ slug: string; name: string }>) => ({
  instanceId,
  driver: instanceId,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-30T00:00:00.000Z",
  models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
});

const mocks = vi.hoisted(() => ({
  saved: [] as Array<unknown>,
  botSaves: [] as Array<[string, unknown]>,
  archived: new Set<string>(),
  settings: { current: null as unknown },
}));

vi.mock("~/state/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/server")>()),
  primaryServerProvidersAtom: Atom.make(() => [
    provider("codex", [
      { slug: "gpt-5.4", name: "GPT-5.4" },
      { slug: "gpt-5.5", name: "GPT-5.5" },
    ]),
    provider("claudeAgent", [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }]),
  ]),
}));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));

vi.mock("~/state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => mocks.settings.current ?? DEFAULT_SERVER_SETTINGS,
  usePrimarySettingsAvailable: () => true,
  useUpdatePrimarySettings: () => (patch: ServerSettingsPatch) => mocks.saved.push(patch),
}));

const bots: BotCard[] = [
  {
    id: "bot-lumi",
    handle: "lumi",
    name: "Lumi",
    main: true,
    character: "lumi",
    threadId: "lumi-main",
    characterState: "idle",
    modelPath: null,
    coreScriptUrl: null,
    sealed: false,
    dailyTokenCap: null,
    shape: "teardrop",
    color: "brown",
    preferredModel: null,
    effectiveModel: codex,
    defaultModel: codex,
  },
  {
    id: "bot-kai",
    handle: "kai",
    name: "Kai",
    main: false,
    character: "kai",
    threadId: "kai-main",
    characterState: "idle",
    modelPath: null,
    coreScriptUrl: null,
    sealed: false,
    dailyTokenCap: null,
    shape: "squircle",
    color: "orange",
    preferredModel: opus,
    effectiveModel: opus,
    defaultModel: codex,
  },
];

vi.mock("../bots/botRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../bots/botRegistry")>()),
  useBotRegistry: () => bots.filter((bot) => !mocks.archived.has(bot.handle)),
  archiveBot: async (handle: string) => {
    mocks.archived.add(handle);
    return true;
  },
  loadBotRegistry: async () => {},
  saveBotSettings: async (handle: string, input: unknown) => {
    mocks.botSaves.push([handle, input]);
    return null;
  },
}));

it("shows the bot defaults and each bot's model, and saves a fallback chain in order", async () => {
  await using screen = await render(<BotsSettings />);

  await expect.element(screen.getByRole("heading", { name: "Bot defaults" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Bot parent model" }))
    .toHaveTextContent("Same as new threads");
  await expect.element(screen.getByText("Bots may hand work to any model.")).toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Restrict bot subagent models" }))
    .not.toBeChecked();
  await expect.element(screen.getByText("Uses default (GPT-5.4)")).toBeVisible();
  await expect.element(screen.getByText("Own model: Claude Opus 4.6")).toBeVisible();

  // Turning on the allow-list starts it empty, which the server reads as "no models".
  await screen.getByRole("switch", { name: "Restrict bot subagent models" }).click();
  expect(mocks.saved.at(-1)).toEqual({
    bots: { ...DEFAULT_SERVER_SETTINGS.bots, subagentModels: [] },
  });

  // A saved chain lists in order and moves with the arrows.
  mocks.settings.current = {
    ...DEFAULT_SERVER_SETTINGS,
    bots: {
      ...DEFAULT_SERVER_SETTINGS.bots,
      fallbackModelSelections: [
        { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
        { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" },
      ],
    },
  };
  await screen.rerender(<BotsSettings key="chain" />);
  await expect.element(screen.getByText("1. GPT-5.5")).toBeVisible();
  await expect.element(screen.getByText("2. Claude Opus 4.6")).toBeVisible();
  await screen.getByRole("button", { name: "Move Claude Opus 4.6 up" }).click();
  expect(mocks.saved.at(-1)).toEqual({
    bots: {
      ...DEFAULT_SERVER_SETTINGS.bots,
      fallbackModelSelections: [
        { instanceId: "claudeAgent", model: "claude-opus-4-6" },
        { instanceId: "codex", model: "gpt-5.5" },
      ],
    },
  });
  mocks.settings.current = null;
});

it("opens a bot's own settings with its model picker on the default", async () => {
  await using screen = await render(<BotsSettings bot="lumi" />);
  const form = page.getByRole("form", { name: "Lumi settings" });
  await expect.element(form).toBeVisible();
  await expect
    .element(form.getByRole("button", { name: "Lumi's model" }))
    .toHaveTextContent("Uses default (GPT-5.4)");
  for (const name of ["Model", "Daily token cap", "Avatar model path", "Voice"]) {
    await expect.element(form.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  const picker = form.getByRole("button", { name: "Lumi's model" }).element();
  const cap = form.getByRole("textbox", { name: "Daily token cap" }).element().parentElement!;
  expect(getComputedStyle(picker).textAlign).toBe("start");
  expect(picker.getBoundingClientRect().height).toBe(cap.getBoundingClientRect().height);
  await expect.element(screen.getByRole("button", { name: "Back to bots" })).toBeVisible();
  // Nothing is saved until Save.
  expect(screen.getByRole("button", { name: "Use default" }).query()).toBeNull();
});

it("turns on Character Mode for one bot, and hides the desktop pet outside the desktop app", async () => {
  mocks.botSaves.length = 0;
  await using screen = await render(<BotsSettings bot="kai" />);
  const form = page.getByRole("form", { name: "Kai settings" });
  const characterMode = form.getByRole("switch", { name: "Character Mode" });
  await expect.element(characterMode).not.toBeChecked();
  expect(form.getByRole("switch", { name: "Desktop pet" }).query()).toBeNull();
  await characterMode.click();
  await expect.element(characterMode).toBeChecked();
  await screen.getByRole("button", { name: "Save" }).click();
  await vi.waitFor(() => expect(mocks.botSaves).toHaveLength(1));
  expect(mocks.botSaves[0]?.[0]).toBe("kai");
  expect(mocks.botSaves[0]?.[1]).toMatchObject({ characterMode: true });
  expect(mocks.botSaves[0]?.[1]).not.toHaveProperty("pet");
});

it("confirms deleting a bot and shows the remaining roster", async () => {
  mocks.archived.clear();
  await using screen = await render(<BotsSettings bot="kai" />, {
    router: "/settings/bots?bot=kai",
  });
  await screen.getByRole("button", { name: "Delete bot" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete Kai?" });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(mocks.archived.size).toBe(0);
  await screen.getByRole("button", { name: "Delete bot" }).click();
  await dialog.getByRole("button", { name: "Delete bot" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.searchStr).toBe(""));
  expect(mocks.archived.has("kai")).toBe(true);
  await screen.rerender(<BotsSettings bot="kai" />);
  await expect.element(screen.getByRole("button", { name: "Lumi settings" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Kai settings" }).query()).toBeNull();
  mocks.archived.clear();
});
