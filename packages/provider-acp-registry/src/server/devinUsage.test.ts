// @effect-diagnostics nodeBuiltinImport:off - seeds temporary SQLite databases.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { devinRateModel, readDevinCliUsage, readDevinProjectionTurnUsage } from "./devinUsage.ts";

describe("devinRateModel", () => {
  it("prices the underlying model independently of effort", () => {
    expect(devinRateModel("claude-opus-5-5-medium")).toBe("claude-opus-5-5");
    expect(devinRateModel("swe-2-1-medium")).toBe("swe-2-1");
    expect(devinRateModel("compactor")).toBe("compactor");
  });
});

it.layer(NodeServices.layer)("readDevinCliUsage", (it) => {
  it.effect("keeps one measured request per session and refreshes after a WAL commit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "devin-cli-usage-" });
      const timestamp = "2026-11-28T15:33:41.717Z";
      const seconds = Math.floor(Date.parse(timestamp) / 1000);
      const dbPath = NodePath.join(root, "sessions.db");
      expect(yield* readDevinCliUsage(root, 0)).toMatchObject({ missing: true, error: false });

      const db = new NodeSqlite.DatabaseSync(dbPath);
      yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
      db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT, last_activity_at INTEGER);
        CREATE TABLE message_nodes (
          row_id INTEGER PRIMARY KEY, session_id TEXT, node_id INTEGER,
          chat_message TEXT, created_at INTEGER
        );
      `);
      const insertSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
      insertSession.run("first", "swe-2-1-medium", seconds);
      insertSession.run("second", "claude-opus-5-5-medium", seconds);
      const input = (outputTokens: number, inputTokens = 847, cacheReadTokens = 145408) =>
        JSON.stringify({
          role: "assistant",
          metadata: {
            request_id: "req-1",
            generation_model: "swe-2-1-medium",
            created_at: timestamp,
            metrics: {
              input_tokens: inputTokens,
              output_tokens: outputTokens,
              cache_read_tokens: cacheReadTokens,
              cache_creation_tokens: null,
              context_input_tokens: 146255,
            },
          },
        });
      const insertNode = db.prepare("INSERT INTO message_nodes VALUES (?, ?, ?, ?, ?)");
      insertNode.run(1, "first", 1, input(460), seconds);
      insertNode.run(2, "first", 2, input(460), seconds);
      insertNode.run(3, "first", 3, JSON.stringify({ role: "user" }), seconds);
      insertNode.run(4, "first", 4, "{bad json", seconds);
      insertNode.run(5, "first", 5, input(0, 0, 0), seconds);
      insertNode.run(
        6,
        "second",
        1,
        JSON.stringify({
          role: "assistant",
          metadata: {
            request_id: "req-1",
            metrics: { input_tokens: 100, output_tokens: 50, cache_creation_tokens: 9001 },
          },
        }),
        seconds,
      );

      const result = yield* readDevinCliUsage(root, seconds * 1000);
      expect(result.error).toBe(false);
      expect([...result.coveredSessionIds].sort()).toEqual(["first", "second"]);
      expect(result.files[0]?.records).toMatchObject([
        {
          provider: "devin",
          sessionId: "first",
          timestampMs: Date.parse(timestamp),
          model: "swe-2-1-medium",
          rateModel: "swe-2-1",
          reportedCostUsd: null,
          totals: {
            uncachedInputTokens: 847,
            cachedInputTokens: 145408,
            cacheCreationTokens: 0,
            outputTokens: 460,
          },
        },
        {
          provider: "devin",
          sessionId: "second",
          timestampMs: seconds * 1000,
          model: "unknown",
          totals: { uncachedInputTokens: 100, cacheCreationTokens: 9001, outputTokens: 50 },
        },
      ]);

      expect(yield* readDevinCliUsage(root, seconds * 1000)).toBe(result);
      db.prepare("UPDATE message_nodes SET chat_message = ? WHERE row_id IN (1, 2)").run(
        input(660),
      );
      const updated = yield* readDevinCliUsage(root, seconds * 1000);
      expect(updated.files[0]?.records.map((record) => record.totals.outputTokens)).toEqual([
        660, 50,
      ]);
    }),
  );
});

it.layer(NodeServices.layer)("readDevinProjectionTurnUsage", (it) => {
  it.effect("counts observed partial tokens for uncovered Devin sessions only", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE orchestration_v2_projection_provider_threads (
          provider_thread_id TEXT PRIMARY KEY, driver TEXT, provider_instance_id TEXT, payload_json TEXT
        )
      `;
      yield* sql`
        CREATE TABLE orchestration_v2_projection_provider_turns (
          provider_turn_id TEXT PRIMARY KEY, provider_thread_id TEXT, run_attempt_id TEXT,
          started_at TEXT, completed_at TEXT, payload_json TEXT
        )
      `;
      const startedAt = "2026-11-28T16:00:00.000Z";
      const completedAt = "2026-11-28T16:02:00.000Z";
      const cases = [
        {
          id: "complete",
          status: "complete",
          inputTokens: 480,
          cachedInputTokens: 400,
          outputTokens: 21,
        },
        { id: "partial", status: "partial", cachedInputTokens: 50 },
        { id: "unavailable", status: "unavailable", outputTokens: 100 },
        { id: "empty-partial", status: "partial" },
        { id: "covered", status: "complete", inputTokens: 1000, outputTokens: 40 },
        { id: "glm", status: "complete", inputTokens: 1000, outputTokens: 50 },
      ] as const;
      for (const { id, status, ...counts } of cases) {
        const instanceId = id === "glm" ? "acpRegistry_glm" : "custom-devin";
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES (
          ${id}, 'acpRegistry', ${instanceId},
          ${JSON.stringify({ nativeThreadRef: { nativeId: id } })}
        )`;
        yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES (
          ${id}, ${id}, NULL, ${startedAt}, ${id === "partial" ? null : completedAt},
          ${JSON.stringify({
            nativeTurnRef: { driver: "acpRegistry", nativeId: `${id}:turn:1` },
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: status,
              hasSubagents: false,
              ...counts,
            },
          })}
        )`;
      }
      const result = yield* readDevinProjectionTurnUsage({
        windowStartMs: Date.parse("2026-11-28T00:00:00Z"),
        configuredDevinInstanceIds: new Set(["custom-devin"]),
        allConfiguredInstanceIds: new Set(["custom-devin", "acpRegistry_glm"]),
        excludeSessionIds: new Set(["covered"]),
      });
      expect(result.error).toBe(false);
      expect(result.records).toMatchObject([
        {
          sessionId: "partial",
          model: "unknown",
          timestampMs: Date.parse(startedAt),
          totals: { uncachedInputTokens: 0, cachedInputTokens: 50, outputTokens: 0 },
        },
        {
          sessionId: "complete",
          timestampMs: Date.parse(completedAt),
          totals: { uncachedInputTokens: 80, cachedInputTokens: 400, outputTokens: 21 },
        },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
