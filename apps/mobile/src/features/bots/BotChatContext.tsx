import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";

import { BotSideConversationSheet } from "./BotSideConversationSheet";
import { BotChatContext, type BotChatScopeValue, type BotSideView } from "./botChatScope";

/**
 * Gives a bot chat's feed rows the bot, its roster and a way to open a two-bot side conversation,
 * which it shows over the chat.
 */
export function BotChatScope(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: EnvironmentBotSummary | null;
  readonly bots: ReadonlyArray<EnvironmentBotSummary>;
  readonly working: boolean;
  readonly children: ReactNode;
}) {
  const threadKey = scopedThreadKey(props);
  const [side, setSide] = useState<{ readonly threadKey: string; readonly view: BotSideView }>();
  if (side !== undefined && side.threadKey !== threadKey) setSide(undefined);
  const { environmentId, threadId, bot, bots } = props;
  const value: BotChatScopeValue = {
    environmentId,
    threadId,
    bot,
    bots,
    openSide: (view) => setSide({ threadKey, view }),
  };
  return (
    <BotChatContext value={value}>
      {props.children}
      {side?.threadKey === threadKey ? (
        <BotSideConversationSheet
          environmentId={environmentId}
          threadId={threadId}
          bot={bot}
          bots={bots}
          view={side.view}
          working={props.working}
          onClose={() => setSide(undefined)}
        />
      ) : null}
    </BotChatContext>
  );
}
