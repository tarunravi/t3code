# Keeping the bot seam small

Official T3 bots are expected upstream. When they ship, map this seam onto theirs. `managedByBotId` stays the only shared field. This fork keeps its own bots easy to rebase until then.

- Bot rows, handoffs, rooms, the event cursor, and schedule links are in `bots.sqlite`. Nothing in `apps/server/src/persistence` is part of the bot work.
- The only shared contract field is optional `managedByBotId` (`BotId`) on thread create, the thread record, and the shell. Old events omit it and still decode.
- Persona and memory reach the model through provider `appContext` at `startTurn`. There is no bot provider.
- Bot tools are not registered on the default `/mcp` tool list, so the measured agent-context budget stays put.
- `node scripts/bots-compat.ts` diffs this branch against `main` and fails on a persistence edit or a contracts line that is not that seam.

The Cubism panel is local to the web app. Each bot has its own model path: `modelPath` on the bot, or `T3_BOT_AVATAR_MODEL_<HANDLE>`. Lumi defaults to `avatar/model/model3.json`. Kai is unset. Swap a model by replacing the files under that bot's `avatar/` directory or by changing the path. The bot layer does not choose an LLM model.
