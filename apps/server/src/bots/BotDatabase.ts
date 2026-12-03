// Adapted from R3 Code (MIT): https://github.com/rohit3a/t3code/tree/feat/bots-v1
// The bots database is a SqlClient under its own key so it never shares statev2.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

export class BotDatabase extends Context.Service<BotDatabase, SqlClient.SqlClient>()(
  "t3/bots/BotDatabase",
) {}

const bootstrap = Effect.fn("BotDatabase.bootstrap")(function* (sql: SqlClient.SqlClient) {
  yield* sql`PRAGMA busy_timeout = 5000`;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* sql`PRAGMA journal_mode = WAL`;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bots_handle_active ON bots (handle)
      WHERE archived_at IS NULL
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_handoffs (
        id TEXT PRIMARY KEY,
        from_bot_id TEXT NOT NULL,
        to_bot_id TEXT NOT NULL,
        source_thread_id TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        depth INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `;
  // Bot-to-bot messages grew out of handoffs: the target's thread, its run and its reply.
  const handoffColumns = new Set(
    (yield* sql<{ readonly name: string }>`PRAGMA table_info(bot_handoffs)`).map(
      (column) => column.name,
    ),
  );
  for (const column of ["target_thread_id", "run_id", "reply", "error", "completed_at"] as const) {
    if (!handoffColumns.has(column)) {
      yield* sql.unsafe(`ALTER TABLE bot_handoffs ADD COLUMN ${column} TEXT`);
    }
  }
  yield* sql`
      CREATE INDEX IF NOT EXISTS bot_handoffs_target_thread
      ON bot_handoffs (target_thread_id, status)
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_router_cursor (
        key TEXT PRIMARY KEY,
        last_sequence INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_schedule_links (
        scheduled_task_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_rooms (
        room_thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        PRIMARY KEY (room_thread_id, bot_id)
      )
    `;
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  // One persistent Cua Space per bot; the Space itself is never auto-stopped
  // and the binding, not the Space, is what `detach` removes.
  yield* sql`
      CREATE TABLE IF NOT EXISTS bot_computers (
        bot_id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        space_name TEXT NOT NULL,
        host_target TEXT NOT NULL,
        image TEXT,
        control_state TEXT NOT NULL,
        takeover_request_id TEXT,
        takeover_reason TEXT,
        takeover_kind TEXT,
        takeover_url TEXT,
        takeover_requested_at TEXT,
        takeover_thread_id TEXT,
        continuation_queued INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )
    `;
  // One Space serves one bot; a second attach to the same Space is refused.
  yield* sql`
      CREATE UNIQUE INDEX IF NOT EXISTS bot_computers_space_id ON bot_computers (space_id)
    `;
  // `network` landed after the table: reset recreates the Space on it.
  const computerColumns = new Set(
    (yield* sql<{ readonly name: string }>`PRAGMA table_info(bot_computers)`).map(
      (column) => column.name,
    ),
  );
  if (!computerColumns.has("network")) {
    yield* sql.unsafe(`ALTER TABLE bot_computers ADD COLUMN network TEXT`);
  }
});

const bootstrapped = Layer.effect(
  BotDatabase,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* bootstrap(sql);
    return sql;
  }),
);

// The sqlite client opens the file while its layer builds. The directory has
// to exist before that layer is returned, or a fresh home fails server start.
export const layerAt = (filename: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      if (filename !== ":memory:") {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fs.makeDirectory(path.dirname(filename), { recursive: true });
      }
      return bootstrapped.pipe(
        Layer.provide(
          NodeSqliteClient.layer({
            filename,
            readerWorker: false,
            writerWorker: false,
            spanAttributes: { "db.name": "bots.sqlite" },
          }),
        ),
      );
    }),
  );
