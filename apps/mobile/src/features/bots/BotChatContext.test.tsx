import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { BotChatScope } from "./BotChatContext";
import { useBotChatScope, type BotSideView } from "./botChatScope";

vi.mock("./BotSideConversationSheet", () => ({
  BotSideConversationSheet: ({ view }: { view: BotSideView }) => (
    <div role="dialog">{view.kind === "sent" ? view.exchangeId : view.senderBotId}</div>
  ),
}));

function OpenConversation() {
  const scope = useBotChatScope();
  return (
    <button onClick={() => scope?.openSide({ kind: "sent", exchangeId: "exchange" })}>Open</button>
  );
}

it("discards an open conversation when either part of its chat identity changes", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (environmentId: string, threadId: string) =>
    act(() =>
      root.render(
        <BotChatScope
          environmentId={EnvironmentId.make(environmentId)}
          threadId={ThreadId.make(threadId)}
          bot={null}
          bots={[]}
          working={false}
        >
          <OpenConversation />
        </BotChatScope>,
      ),
    );
  const open = () => act(() => container.querySelector("button")!.click());
  const dialog = () => container.querySelector('[role="dialog"]');

  try {
    render("first-environment", "common-thread");
    open();
    expect(dialog()?.textContent).toBe("exchange");
    render("second-environment", "common-thread");
    expect(dialog()).toBeNull();
    render("first-environment", "common-thread");
    expect(dialog()).toBeNull();
    open();
    render("first-environment", "another-thread");
    expect(dialog()).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
