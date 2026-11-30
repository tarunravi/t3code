import { BotId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export interface AttributionThread {
  readonly threadId: string;
  readonly managedByBotId: string | null;
  /** The thread that launched this one, such as the bot thread that delegated a helper. */
  readonly parentThreadId: string | null;
}

export interface AttributionSession {
  /** The provider's own session id, the one its transcripts record. */
  readonly sessionId: string;
  readonly threadId: string;
}

/**
 * Maps each provider session to the bot it spent for. A helper thread has no bot of its own,
 * so it takes the nearest bot up its parent chain: a delegate_task child of a bot thread is
 * that bot's spend. A session no bot owns is left out.
 */
export function buildBotAttribution(
  threads: readonly AttributionThread[],
  sessions: readonly AttributionSession[],
): ReadonlyMap<string, BotId> {
  const byId = new Map(threads.map((thread) => [thread.threadId, thread]));
  const resolved = new Map<string, BotId | null>();
  const botFor = (threadId: string): BotId | null => {
    const walked: string[] = [];
    let current: string | null = threadId;
    let bot: BotId | null = null;
    // Lineage is a tree; the visited check only guards against a corrupt cycle.
    while (current !== null && !walked.includes(current)) {
      const known = resolved.get(current);
      if (known !== undefined) {
        bot = known;
        break;
      }
      walked.push(current);
      const thread = byId.get(current);
      if (thread === undefined) break;
      if (thread.managedByBotId !== null) {
        bot = BotId.make(thread.managedByBotId);
        break;
      }
      current = thread.parentThreadId;
    }
    for (const id of walked) resolved.set(id, bot);
    return bot;
  };

  const attribution = new Map<string, BotId>();
  for (const { sessionId, threadId } of sessions) {
    if (attribution.has(sessionId)) continue;
    const bot = botFor(threadId);
    if (bot !== null) attribution.set(sessionId, bot);
  }
  return attribution;
}

export class UsageBotAttribution extends Context.Service<
  UsageBotAttribution,
  {
    /** The current session-to-bot map; empty when the thread store cannot be read. */
    readonly read: Effect.Effect<ReadonlyMap<string, BotId>>;
  }
>()("t3/usage/UsageBotAttribution") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const read = Effect.gen(function* () {
    // Deleted threads stay in: their usage was still spent.
    const threads = yield* sql<{
      readonly thread_id: string;
      readonly managed_by_bot_id: string | null;
      readonly parent_thread_id: string | null;
    }>`
      SELECT thread_id,
        json_extract(payload_json, '$.managedByBotId') AS managed_by_bot_id,
        json_extract(payload_json, '$.lineage.parentThreadId') AS parent_thread_id
      FROM orchestration_v2_projection_threads
    `.pipe(NodeSqliteClient.readOnly);
    const sessions = yield* sql<{
      readonly native_id: string;
      readonly thread_id: string;
    }>`
      SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id, thread_id
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id IS NOT NULL
        AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly);
    return buildBotAttribution(
      threads.map((row) => ({
        threadId: row.thread_id,
        managedByBotId: row.managed_by_bot_id,
        parentThreadId: row.parent_thread_id,
      })),
      sessions.map((row) => ({ sessionId: row.native_id, threadId: row.thread_id })),
    );
  }).pipe(
    // Bot rows are a breakdown of usage already counted; losing them must not fail the read.
    Effect.catchCause((cause) =>
      Effect.logWarning("could not read bot threads for usage attribution", { cause }).pipe(
        Effect.as(new Map<string, BotId>()),
      ),
    ),
    Effect.withSpan("UsageBotAttribution.read"),
  );
  return UsageBotAttribution.of({ read });
});

export const layer = Layer.effect(UsageBotAttribution, make);
