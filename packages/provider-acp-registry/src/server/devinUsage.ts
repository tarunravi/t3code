import { TurnTokenUsage } from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type ProviderUsageInstance,
  type ProviderUsageReader,
  type ProviderUsageScan,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import type { AcpRegistrySettings } from "../settings.ts";
import { isDevinAgent } from "./devinAcp.ts";

const decodeTurnUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const DEVIN_EFFORT_SUFFIX = /-(?:none|minimal|low|medium|high|xhigh|max)$/i;

/**
 * Strips Devin's effort suffixes (`claude-opus-5-5-medium` -> `claude-opus-5-5`) so models in the
 * shared rate table price accurately, while Devin's own models (`swe-2-*`) stay unpriced.
 */
export function devinRateModel(model: string): string {
  const trimmed = model.trim();
  const base = trimmed.replace(DEVIN_EFFORT_SUFFIX, "");
  return base.length > 0 ? base : trimmed;
}

function withDevinRateModel(record: UsageRecord): UsageRecord {
  const rateModel = devinRateModel(record.model);
  return rateModel === record.model ? record : { ...record, rateModel };
}

interface DevinCliNode {
  readonly session_id: string;
  readonly node_id: number;
  readonly stored_at: number;
  readonly request_id: unknown;
  readonly request_at: unknown;
  readonly model: unknown;
  readonly input_tokens: unknown;
  readonly output_tokens: unknown;
  readonly cache_read_tokens: unknown;
  readonly cache_creation_tokens: unknown;
  readonly reasoning_tokens: unknown;
}

function parseDevinCliNode(row: DevinCliNode): UsageRecord | null {
  // Devin's context_input_tokens already includes uncached input, cache reads and writes.
  const outputTokens = tokenCount(row.output_tokens);
  const totals = {
    uncachedInputTokens: tokenCount(row.input_tokens),
    cachedInputTokens: tokenCount(row.cache_read_tokens),
    cacheCreationTokens: tokenCount(row.cache_creation_tokens),
    outputTokens,
    reasoningTokens: Math.min(tokenCount(row.reasoning_tokens), outputTokens),
  };
  if (totalTokens(totals) === 0) return null;

  // Use generation time because imported requests can be stored much later.
  const timestampMs = parseTimestampMs(row.request_at) ?? row.stored_at * 1000;
  if (!Number.isFinite(timestampMs)) return null;

  const requestId = text(row.request_id);
  return withDevinRateModel({
    provider: "devin",
    timestampMs,
    model: text(row.model) || "unknown",
    sessionId: row.session_id,
    totals,
    reportedCostUsd: null,
    speed: "standard",
    // Devin can persist several message nodes for one request.
    dedupeKey: `devin:${JSON.stringify(
      requestId ? ["request", row.session_id, requestId] : ["node", row.session_id, row.node_id],
    )}`,
  });
}

export interface DevinCliUsageReadResult {
  readonly files: readonly { readonly path: string; readonly records: readonly UsageRecord[] }[];
  readonly coveredSessionIds: ReadonlySet<string>;
  readonly missing: boolean;
  readonly error: boolean;
}

// A WAL update can change a row without changing its length or the main database file.
const cliCache = new Map<
  string,
  { version: string; sinceMs: number; result: DevinCliUsageReadResult }
>();
const scanLock = Semaphore.makeUnsafe(1);

function fileVersion(info: FileSystem.File.Info) {
  return [
    info.dev,
    Option.getOrNull(info.ino),
    String(info.size),
    Option.getOrNull(info.mtime)?.getTime(),
    Option.getOrNull(info.birthtime)?.getTime(),
  ].join(":");
}

export const readDevinCliUsage = Effect.fn("readDevinCliUsage")(function* (
  root: string,
  sinceMs: number,
): Effect.fn.Return<DevinCliUsageReadResult, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dbPath = path.join(root, "sessions.db");
  const coveredSessionIds = new Set<string>();
  const empty = { files: [], coveredSessionIds, missing: false, error: false };

  if (yield* Effect.isSuccess(fileSystem.readLink(dbPath))) return { ...empty, missing: true };
  const info = yield* Effect.result(fileSystem.stat(dbPath));
  if (info._tag === "Failure") {
    const missing = info.failure.reason._tag === "NotFound";
    cliCache.delete(dbPath);
    return { ...empty, missing, error: !missing };
  }
  if (info.success.type !== "File") return { ...empty, missing: true };

  const wal = yield* Effect.option(fileSystem.stat(`${dbPath}-wal`));
  const version = `${fileVersion(info.success)}/${Option.getOrElse(Option.map(wal, fileVersion), () => "no-wal")}`;
  const cached = cliCache.get(dbPath);
  if (cached?.version === version && cached.sinceMs <= sinceMs) return cached.result;

  const sinceSec = Math.max(0, Math.floor(sinceMs / 1000));
  const result = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* sql<{ readonly id: string }>`SELECT id FROM sessions`;
    // Keep the indexed session cutoff ahead of the large message blobs, even with ORDER BY.
    const rows = yield* sql<DevinCliNode>`
      SELECT node.node_id, node.session_id, node.created_at AS stored_at,
        node.chat_message ->> '$.metadata.request_id' AS request_id,
        node.chat_message ->> '$.metadata.created_at' AS request_at,
        node.chat_message ->> '$.metadata.generation_model' AS model,
        node.chat_message ->> '$.metadata.metrics.input_tokens' AS input_tokens,
        node.chat_message ->> '$.metadata.metrics.output_tokens' AS output_tokens,
        node.chat_message ->> '$.metadata.metrics.cache_read_tokens' AS cache_read_tokens,
        node.chat_message ->> '$.metadata.metrics.cache_creation_tokens' AS cache_creation_tokens,
        node.chat_message ->> '$.metadata.metrics.reasoning_tokens' AS reasoning_tokens
      FROM sessions AS session
      CROSS JOIN message_nodes AS node ON node.session_id = session.id
      WHERE session.last_activity_at >= ${sinceSec} AND node.created_at >= ${sinceSec}
        AND CASE WHEN json_valid(node.chat_message)
          THEN node.chat_message ->> '$.role' = 'assistant'
            AND json_type(node.chat_message, '$.metadata.metrics') = 'object'
          ELSE false
        END
      ORDER BY node.row_id
    `;
    const records: UsageRecord[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const record = parseDevinCliNode(row);
      if (record?.dedupeKey == null || seen.has(record.dedupeKey)) continue;
      seen.add(record.dedupeKey);
      records.push(record);
    }
    return {
      ...empty,
      files: [{ path: dbPath, records }],
      coveredSessionIds: new Set(sessions.map(({ id }) => id)),
    };
  }).pipe(
    (read) => Effect.flatMap(SqlClient.SqlClient, (sql) => sql.withTransaction(read)),
    Effect.provide(
      NodeSqliteClient.layer({ filename: dbPath, readonly: true, writerWorker: true }),
    ),
    Effect.catchTags({ SqlError: () => Effect.succeed({ ...empty, error: true }) }),
  );

  if (!result.error) cliCache.set(dbPath, { version, sinceMs, result });
  return result;
}, scanLock.withPermit);

const REMOVED_DEVIN_INSTANCE_ID = /^acpRegistry_devin(?:$|_)/i;

function isDevinProjectionInstance(
  instanceId: string,
  configuredDevinInstanceIds: ReadonlySet<string>,
  allConfiguredInstanceIds: ReadonlySet<string>,
): boolean {
  if (configuredDevinInstanceIds.has(instanceId)) return true;
  if (allConfiguredInstanceIds.has(instanceId)) return false;
  // History for a removed Devin instance still counts when its instance ID identifies Devin.
  return REMOVED_DEVIN_INSTANCE_ID.test(instanceId);
}

function nativeSessionIdFromTurn(nativeThreadId: string, nativeTurnId: string): string {
  if (nativeThreadId.length > 0) return nativeThreadId;
  const turnMarker = nativeTurnId.indexOf(":turn:");
  return turnMarker > 0 ? nativeTurnId.slice(0, turnMarker) : "";
}

export interface DevinProjectionUsageResult {
  readonly records: readonly UsageRecord[];
  readonly error: boolean;
}

/**
 * Reads recorded Devin turns from `orchestration_v2_projection_provider_turns` for sessions absent
 * from `sessions.db`. Buckets by `completed_at ?? started_at` and skips unavailable or zero-token rows.
 */
export const readDevinProjectionTurnUsage = Effect.fn("readDevinProjectionTurnUsage")(
  function* (options: {
    readonly windowStartMs: number;
    readonly configuredDevinInstanceIds: ReadonlySet<string>;
    readonly allConfiguredInstanceIds: ReadonlySet<string>;
    readonly excludeSessionIds: ReadonlySet<string>;
  }): Effect.fn.Return<DevinProjectionUsageResult, never, SqlClient.SqlClient> {
    const sql = yield* SqlClient.SqlClient;
    const sinceIso = DateTime.formatIso(DateTime.makeUnsafe(Math.max(0, options.windowStartMs)));

    const rows = yield* sql<{
      readonly provider_turn_id: string;
      readonly provider_thread_id: string;
      readonly started_at: string | null;
      readonly completed_at: string | null;
      readonly provider_instance_id: string | null;
      readonly native_thread_id: string | null;
      readonly turn_session_id: string | null;
      readonly native_turn_id: string | null;
      readonly turn_model: string | null;
      readonly served_model: string | null;
      readonly reported_cost_usd: number | null;
      readonly turn_token_usage_json: string | null;
    }>`
    SELECT
      turn.provider_turn_id,
      turn.provider_thread_id,
      turn.started_at,
      turn.completed_at,
      pth.provider_instance_id,
      json_extract(pth.payload_json, '$.nativeThreadRef.nativeId') AS native_thread_id,
      json_extract(turn.payload_json, '$.nativeThreadRef.nativeId') AS turn_session_id,
      json_extract(turn.payload_json, '$.nativeTurnRef.nativeId') AS native_turn_id,
      json_extract(turn.payload_json, '$.model') AS turn_model,
      json_extract(turn.payload_json, '$.servedModel') AS served_model,
      json_extract(turn.payload_json, '$.reportedCostUsd') AS reported_cost_usd,
      json_extract(turn.payload_json, '$.turnTokenUsage') AS turn_token_usage_json
    FROM orchestration_v2_projection_provider_turns AS turn
    JOIN orchestration_v2_projection_provider_threads AS pth
      ON pth.provider_thread_id = turn.provider_thread_id
    WHERE (pth.driver = 'acpRegistry' OR json_extract(turn.payload_json, '$.nativeTurnRef.driver') = 'acpRegistry')
      AND json_type(turn.payload_json, '$.turnTokenUsage') = 'object'
      AND json_extract(turn.payload_json, '$.turnTokenUsage.usageStatus') IN ('complete', 'partial')
      AND COALESCE(turn.completed_at, turn.started_at) >= ${sinceIso}
    ORDER BY COALESCE(turn.completed_at, turn.started_at), turn.provider_turn_id
  `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catchTags({
        SqlError: () => Effect.succeed(null),
      }),
    );

    if (rows === null) {
      return { records: [], error: true };
    }

    const records: UsageRecord[] = [];
    for (const row of rows) {
      const instanceId = text(row.provider_instance_id);
      if (
        !isDevinProjectionInstance(
          instanceId,
          options.configuredDevinInstanceIds,
          options.allConfiguredInstanceIds,
        )
      ) {
        continue;
      }

      const nativeSessionId = nativeSessionIdFromTurn(
        text(row.turn_session_id) || text(row.native_thread_id),
        text(row.native_turn_id),
      );
      if (nativeSessionId.length > 0 && options.excludeSessionIds.has(nativeSessionId)) {
        continue;
      }

      if (typeof row.turn_token_usage_json !== "string") continue;
      const parsedUsage = decodeTurnUsage(row.turn_token_usage_json);
      if (Option.isNone(parsedUsage)) continue;
      const usage = parsedUsage.value;
      if (usage.usageStatus === "unavailable" || usage.localCommand) continue;

      // TurnTokenUsage contract: inputTokens includes cached reads and cache writes, and
      // outputTokens includes reasoningTokens.
      const cachedInputTokens = usage.cachedInputTokens ?? 0;
      const cacheCreationTokens = usage.cacheCreationTokens ?? 0;
      const uncachedInputTokens = Math.max(
        0,
        (usage.inputTokens ?? 0) - cachedInputTokens - cacheCreationTokens,
      );
      const outputTokens = tokenCount(usage.outputTokens);
      const reasoningTokens = Math.min(tokenCount(usage.reasoningTokens), outputTokens);
      const totals = {
        uncachedInputTokens,
        cachedInputTokens,
        cacheCreationTokens,
        outputTokens,
        reasoningTokens,
      };
      if (totalTokens(totals) === 0) continue;

      const timestampMs = parseTimestampMs(row.completed_at) ?? parseTimestampMs(row.started_at);
      if (timestampMs === null || timestampMs < options.windowStartMs) continue;

      const model =
        text(row.turn_model) ||
        text(row.served_model) ||
        (usage.models?.length === 1 ? usage.models[0] : undefined) ||
        "unknown";
      const reportedCostUsd =
        typeof row.reported_cost_usd === "number" &&
        Number.isFinite(row.reported_cost_usd) &&
        row.reported_cost_usd >= 0
          ? row.reported_cost_usd
          : null;

      records.push(
        withDevinRateModel({
          provider: "devin",
          timestampMs,
          model,
          sessionId: nativeSessionId || row.provider_thread_id,
          totals,
          reportedCostUsd,
          speed: "standard",
          dedupeKey: `devin:turn:${row.provider_turn_id}`,
        }),
      );
    }

    return { records, error: false };
  },
);

const resolveDevinDataDir = Effect.fn("resolveDevinDataDir")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDirectory =
    environment["HOME"]?.trim() ||
    environment["USERPROFILE"]?.trim() ||
    (yield* HostProcess.HomeDirectory);
  const xdgDataHome = environment["XDG_DATA_HOME"]?.trim();
  const dataHome =
    xdgDataHome && path.isAbsolute(xdgDataHome)
      ? xdgDataHome
      : path.join(homeDirectory, ".local", "share");
  const resolved = path.join(dataHome, "devin", "cli");
  return yield* fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
});

export type DevinUsageReaderEnv =
  | FileSystem.FileSystem
  | Path.Path
  | ProviderHost.ProviderHost
  | SqlClient.SqlClient;

function supportsDevinUsageInstance(instance: ProviderUsageInstance<AcpRegistrySettings>): boolean {
  return instance.configured
    ? instance.config !== undefined && isDevinAgent(instance.config)
    : true;
}

export const devinUsageReader: ProviderUsageReader<AcpRegistrySettings, DevinUsageReaderEnv> = {
  kind: "scan",
  provider: "devin",
  rateModel: devinRateModel,
  supportsInstance: supportsDevinUsageInstance,
  scan: Effect.fn("devinUsageReader.scan")(function* ({ instances, settings, windowStartMs }) {
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;

    // Scan readers still run with zero instances because some use that for their default account;
    // Devin has no default instance, so an empty selection means there is nothing to read.
    if (instances.length === 0) return [];

    const configuredDevinInstanceIds = new Set<string>();
    const roots = new Set<string>();
    for (const instance of instances) {
      if (!supportsDevinUsageInstance(instance)) continue;
      if (instance.configured) configuredDevinInstanceIds.add(instance.instanceId);
      roots.add(yield* resolveDevinDataDir(instance.environment));
    }

    const cliScans = yield* Effect.forEach(
      roots,
      (dir) =>
        readDevinCliUsage(dir, windowStartMs).pipe(Effect.map((result) => ({ dir, result }))),
      { concurrency: "unbounded" },
    );

    const coveredSessionIds = new Set<string>();
    const sources: ProviderUsageScan[] = [];
    for (const { dir, result } of cliScans) {
      for (const sessionId of result.coveredSessionIds) {
        coveredSessionIds.add(sessionId);
      }
      sources.push({
        dir,
        files: result.missing && !result.error ? null : result.files,
        status: result.error ? "partial" : "ok",
        ...(result.error ? { message: "Some Devin CLI history could not be read." } : {}),
      });
    }

    const projection = yield* readDevinProjectionTurnUsage({
      windowStartMs,
      configuredDevinInstanceIds,
      allConfiguredInstanceIds: new Set(Object.keys(settings.providerInstances)),
      excludeSessionIds: coveredSessionIds,
    });
    if (projection.records.length > 0 || projection.error) {
      sources.push({
        dir: host.paths.stateDir,
        files: [
          { path: path.join(host.paths.stateDir, "statev2.sqlite"), records: projection.records },
        ],
        status: projection.error ? "partial" : "ok",
        ...(projection.error
          ? { message: "Some recorded Devin turn usage could not be read." }
          : {}),
      });
    }

    return sources;
  }),
};
