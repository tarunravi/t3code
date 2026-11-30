# Bots

A bot is a long-lived persona on a normal T3 thread. Any provider can run it. The bot's files and schedule links live in a separate `bots.sqlite` under the T3 home (`<T3 home>/bots/bots.sqlite`), not in the thread database.

Lumi and Kai are created when the server starts. Lumi is the main bot. Each gets its own thread then too, if no thread is already tagged with its id, and that id is kept in `bot_settings` under `main-thread:<bot id>`. Starting the server again does not add a second thread. Each bot's files are `<T3 home>/bots/<handle>/` (for example `bots/lumi/`):

- `AGENTS.md` and `IDENTITY.md` are the persona. Providers that read `AGENTS.md` from the project see the same text the turn injects.
- `MEMORY.md` is durable memory. Topics and playbooks are `topics/*.md` and `playbooks/*.md`.
- `avatar/model/model3.json` is the default Live2D model for Lumi and Kai. It is not included. Set `modelPath` on the bot, or `T3_BOT_AVATAR_MODEL_<HANDLE>` (for example `T3_BOT_AVATAR_MODEL_KAI`), to point at another `model3.json` under that bot's `avatar/` directory. A custom `modelPath` wins over the environment variable. Other bots have no default model.

## The bot view

The top of the sidebar is a row of bots. The star marks the parent bot, the main VTuber (Lumi by default). Hover another bot and press its star to move the parent there (`PATCH /api/bots/<handle>` with `{"main":true}`).

- Pick a bot to open its own thread. The thread list below then shows only that bot's threads. "All" shows every thread again.
- The plus button starts another thread for the picked bot (`POST /api/bots/<handle>/threads`, scope `orchestration:operate`).
- On a bot's thread, the microphone button in the avatar dock switches to voice mode. The avatar fills the conversation area with the bot's latest line as a caption, and the composer stays below, so its microphone or the keyboard talks to the bot. "Show chat" brings back the chat with the avatar beside it. The choice is remembered.

### Talking to a bot

In voice mode the bot reads its final reply aloud once the turn finishes, and its Live2D mouth follows the audio. Progress notes it writes mid-turn ("I'll check that first") stay in the chat and are not read.

- **Hold to talk**: hold the button, speak, release. What you said shows under the bot's name and goes to its thread as your next message.
- **Hands-free**: press it once and just talk. A clip ends after about a second of quiet. It stops listening while the bot thinks or speaks, so it never hears itself. Press it again to stop.
- The speaker button mutes or unmutes replies. Replies older than 30 seconds when their turn finishes are not read.
- The caption under the avatar is the reply as plain text: no backticks, bold marks, link targets or code blocks.

Speech uses xAI, the provider behind Forge's realtime voice: text to speech (`POST /api/bots/<handle>/speech`, body `{ "text": ... }`) and speech to text (`POST /api/bots/<handle>/transcribe`, body is the recorded clip). Both need the `orchestration:operate` scope and an xAI key on the server in `XAI_API_KEY`, or in a file named by `XAI_KEY_FILE`. The key never reaches the browser. Markdown, code blocks and links are not read, and a reply is capped at 600 characters, so one spoken reply costs at most about $0.009 (TTS is $15 per million characters; STT is $0.10 per hour).

xAI TTS returns per-letter timings, not visemes. T3 estimates a viseme per letter from English spelling (vowel teams like "oo" and "ea", a silent final e, m/b/p as shut lips) and drives the rig's Cubism vowel shapes `ParamA`, `ParamI`, `ParamU`, `ParamE` and `ParamO` with it, scaled by the clip's loudness, alongside `ParamMouthOpenY` and `ParamMouthForm`. A consonant holds the nearest vowel in its word at half strength. These are phonemes guessed from text, not read from the audio, so unusual spellings can pick the wrong shape. A rig without the vowel parameters still moves with open and form.

## Bot settings

Four settings can change without touching `bots.sqlite`: `preferredModel`, `dailyTokenCap`, `modelPath` and `voice`.

- In the app, open the bot's thread and press the settings button at the top of the avatar dock. Empty fields clear the setting.
- Over HTTP, `PATCH /api/bots/<handle>` with a JSON body holding any of them, for example `{"preferredModel":{"instanceId":"grok","model":"grok-4.7"},"dailyTokenCap":200000}`. `null` clears a field, and unknown fields are refused. The session needs the `settings:write` scope. `GET /api/bots/<handle>` reads one bot back.

A new `preferredModel` also switches the bot's own thread to that model, so its next turn uses it. Clearing it leaves the thread on its current model. `modelPath` is a path inside the bot's directory or an http(s) URL. `voice` is an xAI voice id (`GET https://api.x.ai/v1/tts/voices` lists them); without one, Lumi speaks as `ara` and Kai as `rex`, Forge's female and male picks, and other bots as `eve`.

## Which model a bot runs

The bot layer picks a model only when it creates the bot's thread:

1. The bot's own `preferredModel` (`{ instanceId, model }`), if set.
2. Otherwise the server's `defaultModelSelection`. When that provider's usage window is spent and `fallbackModelSelection` is usable, the fallback is used instead, the same rule the composer follows for a new thread.
3. Otherwise `textGenerationModelSelection`, the small model T3 uses for titles. Set a default model so a bot does not end up there.

After that the thread keeps its model like any thread. Change it in the composer and later turns use the new one. There is no per-turn fallback chain in the bot layer, and the bot has no parent model or subagents of its own. The provider can still start its own native subagents, and T3's `delegate_task` tool can hand work to another provider's thread.

## Add a bot

Create a row with a handle, a role prompt, and a memory directory. Point `mainThreadId` at the thread it should live on, or set `managedByBotId` when creating that thread. Hatch routines use the task id `hatch:<bot id>:<slug>` and a row in `bot_schedule_links`. That does not add a column to scheduled tasks.

A sealed bot's turn context names an allowlist. A daily token cap counts input and output tokens from each completed provider turn: the provider's per-turn counters (`turnTokenUsage`) when it reports them, then the turn's context snapshot, then the growth in `usedTokens`. Grok reports per-turn counters. The next turn is refused once the cap is spent. The refusal is a usage limit that resets at the next UTC midnight, so the thread shows "Usage limit reached" and can resume at the reset like a provider limit. Neither one is a process sandbox: a sealed bot's allowlist is a line in its prompt, and nothing enforces it.

`@handle` in a handoff prompt routes to that bot. Handoffs stop at depth 3. A room is a thread id plus member bots in `bot_rooms`.

## The avatar

On a bot's own thread, the web and desktop app show that bot beside the thread. Other threads show no dock. Collapse it to a narrow strip. The face follows the thread: idle, thinking, speaking, or error. Tool use, a question, a rate limit, and a long idle pick a more specific expression. The line under the avatar says the same in words. "Last turn failed" means the thread's latest turn ended in an error and stays until a turn succeeds. "Resting: usage limit reached" means a provider limit or the bot's daily cap stopped the last turn.

The model loads from `/api/bots/<handle>/avatar/` plus that bot's model path. Lumi and Kai use `avatar/model/model3.json` until a setting or `T3_BOT_AVATAR_MODEL_<HANDLE>` names another file. A bot without a model stays a plain face.

### Cubism Core

Live2D Cubism Core is proprietary, so this repo does not include it. The server downloads the official `live2dcubismcore.min.js` from Live2D on first use into `<T3 home>/bots/.cubism/` (`T3_BOT_CUBISM_CORE_URL` picks another source, `off` turns it off). A copy at `<T3 home>/bots/<handle>/avatar/live2dcubismcore.min.js` wins. Lumi and Kai ship with models in `packages/bots/avatars/`; a model dropped next to `<T3 home>/bots/<handle>/avatar/model/model3.json` overrides the bundled one. See [Forge bots](../forge-bots.md).

The web app bundles `pixi.js` 6 and `pixi-live2d-display` 0.4 (Cubism 4 build). The dock frames the model from head to hips and caps the ticker so it does not repaint at the display refresh rate. Model paths are relative to the bot's directory, and the leading `avatar/` is dropped when the panel fetches them, so `avatar/model/model3.json` loads from `/api/bots/lumi/avatar/model/model3.json`.

Lip sync is a stub: PCM samples can set the Cubism parameter `ParamMouthOpenY`. Nothing speaks by default.

## Upstream

When upstream ships bots, this fork maps onto them. `managedByBotId` stays the only shared field.

`node scripts/bots-compat.ts` checks that this branch does not edit `apps/server/src/persistence` and that the `packages/contracts` diff only adds `BotId` and `managedByBotId`. See [Keeping the bot seam small](../BOTS_UPSTREAM_SYNC.md).
