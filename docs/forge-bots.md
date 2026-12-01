# Forge bots: Lumi and Kai

This fork of T3 Code ships two character presets with Live2D avatars and voices.

| Bot  | Role                    | Voice (xAI) | Avatar                              |
| ---- | ----------------------- | ----------- | ----------------------------------- |
| Lumi | Bright junior companion | `ara`       | `packages/bots/avatars/lumi/model/` |
| Kai  | Calm senior developer   | `rex`       | `packages/bots/avatars/kai/model/`  |

## Install

You need Node 26.13.1, pnpm 12 (through corepack), git, and at least one coding agent CLI set up (Grok Build, Claude Code, Codex, ...). Voice needs an xAI API key.

```bash
git clone https://github.com/tarunravi/t3code.git
cd t3code
corepack enable
pnpm install
export XAI_API_KEY=...        # or XAI_KEY_FILE=/path/to/a/0600/file holding the key
pnpm dev
```

Open the pairing URL the server prints (`http://localhost:5733/pair#token=...`). T3 serves the avatars from the bundled library and downloads Live2D Cubism Core on first use.

For a built server instead of dev mode:

```bash
pnpm exec vp run --filter t3 --filter @t3tools/web build
node apps/server/dist/bin.mjs serve --port 3773
```

`pnpm build` also builds the desktop app, which on Linux needs `libsecret-1-dev` and `pkg-config`.

## Try it

1. Press the plus button in the sidebar's Bots section. Turn on Character Mode, choose Lumi or Kai, and create the bot.
2. Press the microphone in the dock for voice mode. Hold to talk, or turn on hands-free. The bot speaks only its final reply, and the mouth follows the words.
3. "Show chat" goes back to the chat with the avatar docked.

## Models

A new bot follows the model configured in Settings → Bots. Pick a preferred model in the bot's settings to give it its own default.

## Settings

| Env                             | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `XAI_API_KEY` or `XAI_KEY_FILE` | xAI key for speech and listening. Never sent to the browser or logged. |
| `T3_BOT_AVATAR_MODEL_<HANDLE>`  | Another model3.json path for a bot.                                    |
| `T3_BOT_AVATAR_LIBRARY`         | Another folder of `<handle>/model/` avatars.                           |
| `T3_BOT_CUBISM_CORE_URL`        | Another Cubism Core source, or `off` to never download it.             |

A file in `<T3 home>/bots/<handle>/avatar/` always wins over the bundled one, so you can drop in your own model.

## Licences

Cubism Core is Live2D's proprietary runtime under the [Live2D Proprietary Software License](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html). It is not in this repo; the server fetches the official file on first use. Set `T3_BOT_CUBISM_CORE_URL=off` and copy it yourself if you prefer. The Lumi and Kai art and rigs are Forge's own generated characters.

## Updating the avatars

The models come from the Forge rig pipeline (see `packages/bots/avatars/README.md` for the runs). Replace a bot's `model/` folder with a new export, keeping `model3.json` as the entry file.
