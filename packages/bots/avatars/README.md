# Bundled bot avatars

Live2D models for the seeded bots, served at `/api/bots/<handle>/avatar/model/...` when the bot's own `<T3 home>/bots/<handle>/avatar/` has no file of that name.

| Bot  | Source run (final, overnight 2026-11-30)                                                                                          |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- |
| lumi | Forge rig lane `lumi-m`, run `lumim_32` (`lumi_t3`), vtuber-forge d269e28, 30 degree head turn                                    |
| kai  | Forge rig lane `kai`, run `p22` (`kai_flagship`), vtuber-forge d269e28; moc3 p22b: coat backing follows the coat hem on body sway |

Each `model/model3.json` is the run's `<name>.model3.json`, renamed. Only files it references are kept. The art is Tarun's own generated characters.

Live2D Cubism Core is not in the repo. The server fetches it from Live2D on first use. See `docs/forge-bots.md`.
