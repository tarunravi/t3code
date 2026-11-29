# Bot layer progress

Running log for the VTuber bot work on `cursor/bot-vtuber-layer-b8f1`. Times are UTC.

## 2026-11-29T17:10:00Z - start

Read the fork audit and the Lumi/Kai research. Upstream already has threads, provider adapters, scheduled tasks, and the Orchestrator MCP. The audit's recommendation is a provider-agnostic layer on those surfaces, not a new provider adapter and not new orchestration event types.

Decisions:

- New package `@t3tools/bots` holds the definition, markdown memory, routine plan, MCP tool handler, and avatar pose mapping. It does not import provider adapters.
- A bot is a directory: `bot.json`, `AGENTS.md`, `memory/MEMORY.md`, and an `avatar/` folder. The main bot is Lumi. Kai is a template, not seeded.
- Threads stay normal T3 threads. `t3 bot sync --apply` registers the bot directory as a project and launches an idle thread through the public Orchestrator MCP (`t3_project_create`, `t3_thread_launch`, `schedule_task`).
- Tools are a small MCP server (`stdio`, and `POST /api/bots/<slug>/mcp`) for memory and avatar lines. Sync writes `.mcp.json` and `.cursor/mcp.json` into the bot project so whichever provider is selected can load them. No per-adapter edit.
- The avatar is a dock beside the thread in the web UI, which the desktop app already hosts. It maps shell activity to expressions. Live2D loads `model3.json` at runtime. The Cubism Core binary is not vendored.
- `schedule_task` from outside a thread cannot bind a run to an existing thread id. Routines are created on the bot's project and record `boundToThread: false`. Binding them onto the main thread is an open question.
- Mobile is out of this change. The research asked for a head bubble there later.

Next: package, tests, server route, CLI, dock, docs.

## 2026-11-29T17:20:00Z - pass 2, change of base

The updated audit ranks R3 Code (`rohit3a/t3code` `feat/bots-v1`, MIT, 92 bot tests, close to current upstream) above a from-scratch sidecar. Official T3 bots are coming, so the fork seam stays small.

New plan:

- Port the shape of R3's bot modules into `apps/server/src/bots/`, with MIT attribution. Separate `bots.sqlite` (`payload_json`). Do not add a migration or a column on upstream `statev2` or `scheduled_tasks`.
- The only shared contract field is optional `managedByBotId` on thread create, the thread record, and the shell. It rides in the existing thread `payload_json`. Hatch routines are namespaced `hatch:<botId>:<slug>` and linked in the bots database, not by a new scheduled-task column.
- `BotTurnContext` merges persona and memory into provider `appContext` at `startTurn`. Any provider. No bot adapter.
- Memory kinds from R3: `IDENTITY.md`, `MEMORY.md`, `topics/`, `playbooks/`, plus Threebot's `AGENTS.md` so the project root carries the persona. Upkeep can archive overflow. A nightly review proposes changes and does not apply them.
- Handoff, `@handle` mentions, and a room membership table. Character states from Threebot (`idle`, `thinking`, `speaking`, `error`) drive the VTuber panel.
- Safety from rejects, as behavior rather than a copied sandbox: a daily token cap, and sealed bots whose prompt and bot tools stay inside an allowlist. No bwrap and no second vault process.
- Cubism panel is ours. Core binary is not vendored.
- `scripts/bots-compat.ts` checks that persistence migrations are untouched and that the contracts diff only adds this seam. Bot MCP tools stay out of the default `/mcp` tool list so the measured agent-context budget does not grow.

The earlier `@t3tools/bots` sketch (a JSON file per bot and a sync CLI) is folded into this. Pure helpers stay in that package. State and the turn hook live on the server.

## 2026-11-29T17:40:00Z - implemented

Built on the branch:

- `apps/server/src/bots/` with a separate `bots.sqlite`, Lumi seeded on first `/api/bots` read, memory files, handoff depth 3, rooms, a router cursor, daily token caps, and sealed-bot instructions. MIT note in `NOTICE.md`.
- `BotTurnContext` is optional at `startTurn`. Threads without a bot are unchanged.
- Optional `managedByBotId` on thread create, the thread record, launch, fork, and the shell. No persistence migration.
- Hatch ids `hatch:<botId>:<slug>` plus `bot_schedule_links`.
- Web/desktop dock beside the thread. Placeholder face until Cubism Core and `model3.json` are dropped in. Lip sync is `mouthOpenFromSamples`.
- `scripts/bots-compat.ts` and `docs/user/bots.md`.
- Tests: `packages/bots` (9) and `apps/server/src/bots/BotStore.test.ts` (1). Server and web typecheck passed.

Not done: registering bot tools on the default `/mcp` list (it would grow the measured agent-context budget), a full port of R3's 90 test files, mobile, and rooms UI.

## 2026-11-29T20:30:00Z - decided defaults

Answers:

- Should Lumi's main thread be created automatically, or only after someone sets `managedByBotId`?
  Automatically. Server start runs `ensureMainBot`, then creates her thread when no live thread has `managedByBotId` set to her id. The id is stored in `bot_settings` under `main-thread:<botId>`. Running it again is a no-op. The first `/api/bots` read still repairs the row if startup did not.
- Where should the daily token count come from, the provider's usage events or a manual record?
  From the provider. A completed turn with `tokenUsage` on a bot-managed thread calls `BotStore.addTokens` with input plus output tokens. If either count is missing, the delta in `usedTokens` is used. `startTurn` refuses, with a clear error, when that bot's daily cap is spent.
- When upstream ships bots, do we delete this seam or map `managedByBotId` onto theirs?
  Map onto upstream bots. `managedByBotId` stays the only shared field.
- Which Cubism model path should the homeserver use for Lumi versus Kai?
  Each bot has its own path. A custom `modelPath` on the bot wins. Otherwise `T3_BOT_AVATAR_MODEL_<HANDLE>` wins. Lumi then defaults to `avatar/model/model3.json`. Kai stays unset. This layer does not choose an LLM model. The thread uses the server's default model selection, or its text-generation selection when that default is empty.

## 2026-11-29T23:05:00Z - live test with Grok

Ran `pnpm dev` on the Grok Bot box with Grok Build 1.0.92 and an xAI API key, default model `grok-4.7` (normal speed). Lumi's thread was seeded on start, Lumi replied, and the Cubism panel rendered her rig. Fixed on `fix/bots-live-test`:

- Lumi's thread took `textGenerationModelSelection` (Codex `gpt-6-luna`, low effort) when no default model was set. It now uses the bot's `preferredModel`, then the default with the composer's fallback rule, then text generation.
- The daily cap never counted Grok turns. Grok sends per-turn counters in the prompt result `_meta.usage` and the `turn_completed` update, and T3 dropped them. The Grok flavor now maps them to ACP `usage` with `reportsPerTurnPromptUsage`, and bot billing reads `turnTokenUsage` first. Verified: one turn recorded 21,704 tokens, and a 1,000-token cap refused the next turn.
- The Live2D panel never loaded. `import("pixi.js")` behind `@vite-ignore` is a bare specifier the browser cannot resolve, and the model URL doubled `avatar/`. Added `pixi.js` 6.5.10 and `pixi-live2d-display` 0.4.0, fixed the path, framed head to hips, and hid the placeholder once the model is up.

Open: the main bot's panel shows on every thread (`botForThread` falls back to the main bot); sealed bots are prompt text only; no HTTP route edits `dailyTokenCap` or `preferredModel` yet.
