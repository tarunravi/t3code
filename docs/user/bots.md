# Bots

A bot is a long-lived persona on a normal T3 thread. Any provider can run it. The bot's files and schedule links live in a separate `bots.sqlite` under the T3 home (`<T3 home>/bots/bots.sqlite`), not in the thread database.

Lumi is created the first time the server handles `/api/bots`. Her files are `<T3 home>/bots/lumi/`:

- `AGENTS.md` and `IDENTITY.md` are the persona. Providers that read `AGENTS.md` from the project see the same text the turn injects.
- `MEMORY.md` is durable memory. Topics and playbooks are `topics/*.md` and `playbooks/*.md`.
- `avatar/model/model3.json` is the Live2D model. It is not included.

## Add a bot

Create a row with a handle, a role prompt, and a memory directory. Point `mainThreadId` at the thread it should live on, or set `managedByBotId` when creating that thread. Hatch routines use the task id `hatch:<bot id>:<slug>` and a row in `bot_schedule_links`. That does not add a column to scheduled tasks.

A sealed bot's turn context names an allowlist. A daily token cap rejects further recorded use after the cap. Neither one is a process sandbox.

`@handle` in a handoff prompt routes to that bot. Handoffs stop at depth 3. A room is a thread id plus member bots in `bot_rooms`.

## The avatar

On a server thread, the web and desktop app show Lumi beside the thread. Collapse her to a narrow strip. The face follows the thread: idle, thinking, speaking, or error. Tool use, a question, a rate limit, and a long idle pick a more specific expression.

The model loads from `/api/bots/<handle>/avatar/` plus the path in the bot row (default `avatar/model/model3.json`).

### Cubism Core

Live2D Cubism Core is proprietary. This repo does not include the binary. Download the Cubism SDK for Web from Live2D, and copy `Core/live2dcubismcore.min.js` to `<T3 home>/bots/lumi/avatar/live2dcubismcore.min.js`. You need rights to the `.moc3` and textures too. Drop those next to `model3.json`. Until both the Core script and the model are present, the panel shows a plain face in the same states.

The page loads `pixi.js` and `pixi-live2d-display` only if those packages are installed. The ticker is capped so the model does not repaint at the display refresh rate.

Lip sync is a stub: PCM samples can set the Cubism parameter `ParamMouthOpenY`. Nothing speaks by default.

## Upstream

`node scripts/bots-compat.ts` checks that this branch does not edit `apps/server/src/persistence` and that the `packages/contracts` diff only adds `BotId` and `managedByBotId`. See [Keeping the bot seam small](../BOTS_UPSTREAM_SYNC.md).
