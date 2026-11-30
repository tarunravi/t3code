import { createMemoryHistory } from "@tanstack/react-router";
import { RunId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { fakeBot } from "../../../test/fakeBots";
import {
  ENVIRONMENT_ID,
  assistantItem,
  installFakeEnvironment,
  threadWithHistory,
  turnItemBase,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("shows a bot's thread as a chat beside its character, and a normal thread as the normal timeline", async () => {
  const seeded = threadWithHistory("lumi-chat", 1);
  const runId = RunId.make("lumi-chat-run-0");
  const at = (id: string, ordinal: number) => turnItemBase(seeded.id, runId, id, ordinal);
  const items: OrchestrationV2TurnItem[] = [
    ...seeded.items,
    {
      ...at("lumi-shell", 2),
      type: "command_execution",
      input: "ls accounts",
      output: "a.csv\n62 accounts",
      exitCode: 0,
    },
    {
      ...at("lumi-mcp", 3),
      type: "dynamic_tool",
      toolName: "mcp__salesforce__list_accounts",
      input: {},
      output: "62 pulled",
    },
    {
      ...at("lumi-helper", 4),
      title: "Account Manager",
      type: "subagent",
      subagentId: "node-helper" as never,
      origin: "app_owned",
      driver: "codex" as never,
      providerInstanceId: "codex" as never,
      childThreadId: null,
      prompt: "Gather the Acme threads",
      result: "Sent over the Acme threads.",
    },
    assistantItem(seeded.id, runId, "lumi-final", 5, "All set, the drafts are queued."),
  ];
  const lumi = { ...seeded, items, managedByBotId: "bot-lumi" };
  const normal = threadWithHistory("plain-thread", 1);
  using _environment = installFakeEnvironment([lumi, normal], {
    bots: [fakeBot({ id: "bot-lumi", name: "Lumi", threadId: lumi.id, main: true })],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1728, 994);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lumi.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const chat = page.getByRole("region", { name: "Conversation with Lumi" });
  await expect.element(chat).toBeVisible();
  await expect.element(chat.getByText("lumi-chat: question 0")).toBeVisible();
  await expect.element(chat.getByText("All set, the drafts are queued.")).toBeVisible();
  // The user's messages sit on the right in bubbles, the bot's replies on the left.
  const userBubble = chat
    .getByText("lumi-chat: question 0")
    .element()
    .closest("[data-bot-chat-user]");
  const replyBubble = chat
    .getByText("All set, the drafts are queued.")
    .element()
    .closest("[data-bot-chat-reply]");
  expect(userBubble).not.toBeNull();
  expect(replyBubble).not.toBeNull();
  const userBox = userBubble!.getBoundingClientRect();
  const replyBox = replyBubble!.getBoundingClientRect();
  const chatBox = chat.element().getBoundingClientRect();
  expect(userBox.right).toBeGreaterThan(chatBox.left + chatBox.width / 2);
  expect(replyBox.left).toBeLessThan(chatBox.left + chatBox.width / 2);
  expect(userBox.left).toBeGreaterThan(replyBox.left);
  // A run of tool calls is one quiet line until opened.
  expect(chat.getByRole("list", { name: "Tool activity" }).query()).toBeNull();
  await chat.getByRole("button", { name: /2 steps/ }).click();
  const tools = chat.getByRole("list", { name: "Tool activity" });
  await expect.element(tools.getByText("62 accounts")).toBeVisible();
  await expect.element(tools.getByText("salesforce list accounts")).toBeVisible();
  // Tool detail stays folded until asked for.
  expect(tools.getByText("$ ls accounts").query()).toBeNull();
  await tools.getByRole("button", { name: /Shell/ }).click();
  await expect.element(tools.getByText(/\$ ls accounts/)).toBeVisible();
  const helpers = chat.getByRole("button", { name: "Messages from Account Manager" });
  await expect.element(helpers).toBeVisible();
  await helpers.click();
  await expect.element(chat.getByText("Sent over the Acme threads.")).toBeVisible();
  await expect.element(page.getByText("Message Lumi")).toBeVisible();
  // The workspace details card and its toggle belong to normal threads.
  expect(page.getByText("Add project script").query()).toBeNull();
  expect(page.getByRole("button", { name: "Toggle thread details panel" }).query()).toBeNull();
  // The character opens as a right-panel tab beside the chat.
  await expect.element(page.getByRole("region", { name: "Lumi's character" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Character", exact: true })).toBeVisible();

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${normal.id}` as never });
  await expect.element(page.getByText("Answer 0 for plain-thread.")).toBeVisible();
  expect(page.getByRole("region", { name: /Conversation with/ }).query()).toBeNull();
  await expect.element(page.getByText("Add project script")).toBeVisible();
});
