import { createMemoryHistory } from "@tanstack/react-router";
import {
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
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
  threadWithQuestion,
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
    {
      ...at("lumi-error", 5),
      type: "error",
      failure: {
        class: "provider_error",
        message: "The first request timed out.",
        code: null,
        retryable: true,
      },
    },
    assistantItem(seeded.id, runId, "lumi-final", 6, "All set, the drafts are queued."),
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
  await expect.element(chat.getByText("The first request timed out.")).toBeVisible();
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

it("keeps live tool details folded and shows bot approvals and questions", async () => {
  const seed = threadWithHistory("bot-approval", 1);
  const runId = RunId.make("bot-approval-run-0");
  const requestId = RuntimeRequestId.make("bot-command-approval");
  const tool = turnItemBase(seed.id, runId, "running-shell", 2);
  const approval = {
    ...seed,
    managedByBotId: "bot-lumi",
    items: [
      ...seed.items,
      {
        ...tool,
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "ls queued-drafts",
        output: "draft-1.txt",
      },
      {
        ...turnItemBase(seed.id, runId, "approval-item", 3),
        type: "approval_request",
        status: "waiting",
        completedAt: null,
        requestId,
        requestKind: "command",
        prompt: "publish drafts",
      },
    ] satisfies OrchestrationV2TurnItem[],
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("approval-node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        createdAt: tool.startedAt,
        resolvedAt: null,
      },
    ] as const,
  };
  const question = {
    ...threadWithQuestion("bot-question", "Which draft should I publish?"),
    managedByBotId: "bot-lumi",
  };
  using _environment = installFakeEnvironment([approval, question], {
    bots: [fakeBot({ id: "bot-lumi", name: "Lumi", threadId: approval.id, main: true })],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1728, 994);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${approval.id}`] }),
  );
  await router.load();
  // AppRoot provides its own router.
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const chat = page.getByRole("region", { name: "Conversation with Lumi" });
  const approvalRow = chat.getByRole("group", { name: "Command approval" });
  await expect.element(approvalRow.getByText("publish drafts")).toBeVisible();
  await expect.element(approvalRow.getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect.element(approvalRow.getByRole("button", { name: "Decline" })).toBeEnabled();
  const activity = chat.getByRole("button", { name: /Working….*1 step/ });
  await expect.element(activity).toHaveAttribute("aria-expanded", "false");
  expect(chat.getByText("ls queued-drafts", { exact: true }).query()).toBeNull();
  await activity.click();
  const tools = chat.getByRole("list", { name: "Tool activity" });
  await expect.element(tools.getByText("ls queued-drafts", { exact: true })).toBeVisible();
  await tools.getByRole("button", { name: /Shell/ }).click();
  await expect.element(tools.getByText(/draft-1\.txt/)).toBeVisible();

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${question.id}` as never });
  await expect.element(page.getByText("Which draft should I publish?")).toBeVisible();
});

it("credits bot-to-bot messages: Messaged line, a side conversation, and Message from on the receiver", async () => {
  const lumiSeed = threadWithHistory("lumi-main", 1);
  const kaiSeed = threadWithHistory("kai-main", 1);
  const lumiRun = RunId.make("lumi-main-run-0");
  const kaiRun = RunId.make("kai-main-run-0");
  const lumiItems: OrchestrationV2TurnItem[] = [
    ...lumiSeed.items,
    {
      ...turnItemBase(lumiSeed.id, lumiRun, "lumi-message-kai", 2),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__message_bot",
      input: { bot: "Kai", message: "Is the release branch green?" },
      output: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "replied",
              bot: { id: "bot-kai", handle: "kai", name: "Kai" },
              reply: "Green. Two flaky tests retried.",
            }),
          },
        ],
      },
    },
    assistantItem(lumiSeed.id, lumiRun, "lumi-after", 3, "Kai says the branch is green."),
  ];
  const kaiItems: OrchestrationV2TurnItem[] = [
    ...kaiSeed.items,
    {
      ...turnItemBase(kaiSeed.id, kaiRun, "kai-inbound", 2),
      type: "user_message",
      messageId: "kai-inbound" as never,
      text: "Is the release branch green?",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: lumiSeed.id,
    },
    assistantItem(kaiSeed.id, kaiRun, "kai-reply", 3, "Green. Two flaky tests retried."),
  ];
  const lumi = { ...lumiSeed, items: lumiItems, managedByBotId: "bot-lumi" };
  const kai = { ...kaiSeed, items: kaiItems, managedByBotId: "bot-kai" };
  using _environment = installFakeEnvironment([lumi, kai], {
    bots: [
      fakeBot({ id: "bot-lumi", name: "Lumi", threadId: lumi.id, main: true, color: "pink" }),
      fakeBot({ id: "bot-kai", name: "Kai", threadId: kai.id, color: "blue", shape: "hex" }),
    ],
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
  const messaged = chat.getByRole("button", { name: "Open the conversation with Kai" });
  await expect.element(messaged).toBeVisible();
  await expect.element(messaged).toHaveTextContent("MessagedKai");
  // The tool call is the event line, not a tool step.
  expect(chat.getByText("t3-code message bot").query()).toBeNull();
  await messaged.click();
  const side = page.getByRole("dialog", { name: "Conversation between Lumi and Kai" });
  await expect.element(side).toBeVisible();
  await expect.element(side.getByText("Is the release branch green?")).toBeVisible();
  await expect.element(side.getByText("Green. Two flaky tests retried.")).toBeVisible();
  const sent = side
    .getByText("Is the release branch green?")
    .element()
    .closest("[data-bot-side-message]");
  const answered = side
    .getByText("Green. Two flaky tests retried.")
    .element()
    .closest("[data-bot-side-message]");
  expect(sent?.getAttribute("data-bot-side-message")).toBe("first");
  expect(answered?.getAttribute("data-bot-side-message")).toBe("second");
  // Each message is labelled with its sender's name in that bot's colour.
  const kaiLabel = answered!.querySelector("span[style]") as HTMLElement | null;
  expect(kaiLabel?.textContent).toBe("Kai");
  expect(kaiLabel?.style.color).toBe("rgb(42, 146, 254)");
  await side.getByRole("button", { name: "Close chat" }).click();
  expect(page.getByRole("dialog", { name: /Conversation between/ }).query()).toBeNull();

  await router.navigate({ to: `/${ENVIRONMENT_ID}/${kai.id}` as never });
  const kaiChat = page.getByRole("region", { name: "Conversation with Kai" });
  const inbound = kaiChat.getByRole("button", { name: "Open the conversation with Lumi" });
  await expect.element(inbound).toBeVisible();
  await expect.element(inbound).toHaveTextContent("Message fromLumi");
  // Lumi's message is not shown as Tarun's bubble.
  const inboundText = kaiChat.getByText("Is the release branch green?").element();
  expect(inboundText.closest("[data-bot-chat-user]")).toBeNull();
  expect(inboundText.closest("[data-bot-chat-inbound]")).not.toBeNull();
  await inbound.click();
  const kaiSide = page.getByRole("dialog", { name: "Conversation between Lumi and Kai" });
  await expect.element(kaiSide.getByText("Green. Two flaky tests retried.")).toBeVisible();
});

it("Character Mode puts the character in the middle with the chat and composer in a column beside it", async () => {
  const seeded = threadWithHistory("kai-chat", 1);
  const kai = { ...seeded, managedByBotId: "bot-kai-character" };
  using _environment = installFakeEnvironment([kai], {
    bots: [fakeBot({ id: kai.managedByBotId, name: "Kai", threadId: kai.id, characterMode: true })],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1728, 994);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${kai.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const stage = page.getByRole("region", { name: "Kai's character" });
  await expect.element(stage).toBeVisible();
  expect(stage.element().getAttribute("data-bot-stage")).toBe("character");
  const chat = page.getByRole("region", { name: "Conversation with Kai" });
  await expect.element(chat.getByText("kai-chat: question 0")).toBeVisible();
  // The chat column and the composer sit to the right of the character.
  const column = document.querySelector("[data-bot-character-chat]");
  const composer = document.querySelector('[data-chat-composer-overlay="true"]');
  expect(column).not.toBeNull();
  const stageBox = stage.element().getBoundingClientRect();
  const columnBox = column!.getBoundingClientRect();
  const composerBox = composer!.getBoundingClientRect();
  expect(columnBox.left).toBeGreaterThanOrEqual(stageBox.right - 1);
  expect(Math.abs(composerBox.left - columnBox.left)).toBeLessThan(2);
  expect(composerBox.width).toBeLessThan(500);
  // One avatar per page: the right-panel character tab does not open.
  expect(document.querySelectorAll("[data-bot-character-panel]").length).toBe(0);

  // No reply caption under the character, and the controls float over the stage instead of taking a row.
  expect(stage.element().querySelector("[data-bot-stage-caption]")).toBeNull();
  const controls = stage.element().querySelector<HTMLElement>("[data-bot-stage-controls]");
  expect(controls).not.toBeNull();
  expect(getComputedStyle(controls!).position).toBe("absolute");
  // The bot's status lives in the header pill now, not in a second pill on the stage.
  expect(
    stage.element().querySelector("[data-bot-stage-status]")?.classList.contains("sr-only"),
  ).toBe(true);

  // The header's centred name pill opens the bot's settings, with a way to Settings → Bots.
  const pill = page.getByRole("button", { name: "Kai settings" });
  await expect.element(pill).toBeVisible();
  const pillBox = pill.element().getBoundingClientRect();
  const headerBox = document.querySelector("[data-chat-header]")!.getBoundingClientRect();
  expect(
    Math.abs(pillBox.left + pillBox.width / 2 - (headerBox.left + headerBox.width / 2)),
  ).toBeLessThan(2);
  await pill.click();
  await expect.element(page.getByRole("button", { name: "All bot settings" })).toBeVisible();
  const settings = document.querySelector<HTMLElement>("[data-bot-header-settings]")!;
  expect(settings.textContent).toContain("Character Mode");
  await expect.poll(() => settings.getBoundingClientRect().width).toBeCloseTo(384, 0);
  const settingsBox = settings.getBoundingClientRect();
  expect(
    Math.abs((settingsBox.left + settingsBox.right) / 2 - (pillBox.left + pillBox.right) / 2),
  ).toBeLessThan(2);
  const viewport = settings.querySelector<HTMLElement>('[data-slot="popover-viewport"]')!;
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
  await page.viewport(360, 720);
  await expect.poll(() => settings.getBoundingClientRect().width).toBeCloseTo(328, 0);
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
  await page.viewport(1728, 994);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => document.querySelector("[data-bot-header-settings]")).toBeNull();

  // Hiding the chat gives the character the whole width, composer underneath.
  await page.getByRole("button", { name: "Hide chat" }).click();
  await expect.element(page.getByRole("button", { name: "Show chat" })).toBeVisible();
  expect(document.querySelector("[data-bot-character-chat]")).toBeNull();
  await page.getByRole("button", { name: "Show chat" }).click();
  await expect.element(chat.getByText("kai-chat: question 0")).toBeVisible();
});
