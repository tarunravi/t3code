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

## 2026-11-29T23:50:00Z - round 2: Kai, settings, dock fixes

On `fix/bots-round2`, tested live on the same box with Grok `grok-4.7`:

- The avatar dock shows only on a bot's own thread. Ordinary threads have no dock.
- The "error" label under Lumi was real state shown badly: her latest turn had been refused by the daily cap, `lastErrorClass` stays set until a turn succeeds, and the dock printed the raw state. A cap refusal is now a `usage_limit` failure with a reset at the next UTC midnight, so the thread shows "Usage limit reached, Resets 7:00 PM" with Resume at reset, and the dock says "Resting: usage limit reached". Other failures read "Last turn failed".
- Kai is seeded at start with his own thread (`main: false`, character `kai`) and defaults to `avatar/model/model3.json`. On the test box his p10 rig (`kai_flagship`) renders, and he replied on Grok.
- `PATCH /api/bots/<handle>` (scope `settings:write`) sets `preferredModel`, `dailyTokenCap` and `modelPath`, and a settings button in the dock edits them. A new preferred model also switches the bot's thread.
- Remounting the avatar (settings save, collapse and expand) drew nothing: `app.destroy(true)` removed the shared canvas. Each mount now makes its own canvas.
- The client-runtime test project had no `testTimeout`, so it used Vitest's 5s default and the megabyte approval-text cases timed out on GitHub runners. It now uses the root's 60s ceiling.

Still open: sealed-bot tool allowlists are prompt text only, with no enforcement.

## 2026-11-30T00:10:00Z - bot view

Tarun asked for a bot-centric UI. A bot row sits at the top of the sidebar with a star on the parent bot; picking a bot opens its thread and filters the thread list to that bot; a plus starts another thread for it. On a bot's thread, voice mode hides the chat and puts the avatar in the middle with the latest reply as a caption, and "Show chat" returns to the chat with the docked avatar. New routes: `POST /api/bots/<handle>/threads`, and `main: true` in the settings patch moves the parent star.

Found on the way: the server never fills `latestVisibleMessage` on the thread shell, so the avatar's "speaking" pose never fired from the shell. Voice mode reads the latest assistant item from the thread instead.

## 2026-11-30T00:40:00Z - bots talk

Voice mode now speaks and listens. Forge's app talks to xAI's realtime speech-to-speech model directly, which would bypass the bot's own agent turn, and its own TTS runs on the Spark GPUs, so T3 uses the same provider's plain endpoints instead: xAI TTS reads each new reply (with letter timings) and xAI STT transcribes hold-to-talk or hands-free clips, which go to the bot's thread as messages. The mouth follows a loudness envelope read from the decoded clip, shaped by the letter being spoken.

Bot thread shells now carry `latestVisibleMessage` (280 characters, bot thread ids only), read in SQL for the shell snapshot and the single-thread shell, so the avatar's speaking pose fires. Other threads keep message bodies out of shells as before.

Voice mode also hides the thread details card and the timeline minimap, and the avatar is framed on the face drawables (psd2live's PartFace and PartHead), which centres Kai.

## 2026-11-30T01:10:00Z - final reply only, plain captions, vowel lip sync

Voice mode speaks only a turn's last assistant message, 700 ms after the thread stops being live (`activityIsLive` from `@t3tools/bots/avatar`), so progress notes are not read; tested live with one note on Lumi and two on Kai, one clip each. Captions use `plainText` from `@t3tools/bots/voice`, the same stripping speech uses. xAI TTS has no viseme output, so `visemeTrack` estimates A/I/U/E/O, closed and consonant per letter from spelling, and the mouth drives `ParamA`..`ParamO` with the loudness envelope. Both rigs carry those parameters; Lumi's shapes are distinct, Kai's are subtle on their own and show mainly through `ParamMouthOpenY`.
