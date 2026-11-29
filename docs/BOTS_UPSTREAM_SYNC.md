# Keeping the bot seam small

Official T3 bots are expected upstream. This fork keeps its own bots easy to drop or rebase.

- Bot rows, handoffs, rooms, the event cursor, and schedule links are in `bots.sqlite`. Nothing in `apps/server/src/persistence` is part of the bot work.
- The only shared contract field is optional `managedByBotId` (`BotId`) on thread create, the thread record, and the shell. Old events omit it and still decode.
- Persona and memory reach the model through provider `appContext` at `startTurn`. There is no bot provider.
- Bot tools are not registered on the default `/mcp` tool list, so the measured agent-context budget stays put.
- `node scripts/bots-compat.ts` diffs this branch against `main` and fails on a persistence edit or a contracts line that is not that seam.

The Cubism panel is local to the web app. Swap the model by replacing the files under the bot's `avatar/` directory, or by changing `modelPath` on the bot row.
