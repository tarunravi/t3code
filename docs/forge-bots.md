# Forge bots: Lumi and Kai

This fork of T3 Code ships two bots with Live2D avatars and voices. Lumi is the starred parent bot. Kai is second.

| Bot  | Role                           | Voice (xAI) | Avatar                              |
| ---- | ------------------------------ | ----------- | ----------------------------------- |
| Lumi | Main companion, starred parent | `ara`       | `packages/bots/avatars/lumi/model/` |
| Kai  | Calm senior developer          | `rex`       | `packages/bots/avatars/kai/model/`  |

## Install

You need Node 26.13.1, pnpm 12 (through corepack), git, and at least one coding agent CLI set up (Grok Build, Claude Code, Codex, ...). Voice needs an xAI API key.

```bash
git clone --branch forge/bots-vtubers https://github.com/tarunravi/t3code.git
cd t3code
corepack enable
pnpm install
export XAI_API_KEY=...        # or XAI_KEY_FILE=/path/to/a/0600/file holding the key
pnpm dev
```

Open the pairing URL the server prints (`http://localhost:5733/pair#token=...`). The first start:

- creates Lumi and Kai with their own threads, with Lumi starred,
- serves their avatars from the bundled library, nothing to copy,
- downloads Live2D Cubism Core once from `cubism.live2d.com` into `<T3 home>/bots/.cubism/`.

Then add the Grok provider: Settings, Providers, Add provider, Grok (it is off on a fresh install and uses the Grok CLI on your PATH). Lumi and Kai run on Grok 4.7 there.

For a built server instead of dev mode:

```bash
pnpm exec vp run --filter t3 --filter @t3tools/web build
node apps/server/dist/bin.mjs serve --port 3773
```

`pnpm build` also builds the desktop app, which on Linux needs `libsecret-1-dev` and `pkg-config`.

## Try it

1. Pick Lumi or Kai in the bot row at the top of the sidebar. The avatar shows next to the chat.
2. Press the microphone in the dock for voice mode. Hold to talk, or turn on hands-free. The bot speaks only its final reply, and the mouth follows the words.
3. "Show chat" goes back to the chat with the avatar docked.

## Models

Lumi and Kai are seeded with the preferred model `grok-4.7` (Grok 4.7) on the `grok` provider, normal speed, so they do not use the Grok CLI's own default model. Add the Grok provider (Settings, Providers, Add provider, Grok) for them to run. Change it any time in the bot's settings or the composer's model picker. Bots seeded before this change keep their old setting.

A bot with no preferred model uses, in order: the server's default model, then the text-generation model. If that provider is not set up (for example Codex with no CLI), an unstarted bot thread moves to the first usable provider, Grok first.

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
