import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { createContext, use } from "react";

/** Which two-bot conversation is open: one this chat's bot started, or one another bot started. */
export type BotSideView =
  | { readonly kind: "sent"; readonly exchangeId: string }
  | { readonly kind: "received"; readonly senderBotId: string };

export interface BotChatScopeValue {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null until the roster loads; the chat still reads as a bot chat. */
  readonly bot: EnvironmentBotSummary | null;
  readonly bots: ReadonlyArray<EnvironmentBotSummary>;
  readonly openSide: (view: BotSideView) => void;
}

export const BotChatContext = createContext<BotChatScopeValue | null>(null);

/** The bot chat around a feed row, or null outside a bot chat. */
export function useBotChatScope(): BotChatScopeValue | null {
  return use(BotChatContext);
}
