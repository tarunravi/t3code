import { memoryKind, tidyMemory, type MemoryKind } from "@t3tools/bots/memoryPath";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type * as BotStore from "./BotStore.ts";

export class BotMemoryError extends Schema.TaggedError<BotMemoryError>()("BotMemoryError", {
  path: Schema.String,
  reason: Schema.Literals(["invalid", "io"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "invalid"
      ? "That memory path is not one of the bot's files."
      : "The bot memory file could not be saved.";
  }
}

export class BotMemory extends Context.Service<
  BotMemory,
  {
    readonly write: (
      bot: Pick<BotStore.StoredBot, "memoryRoot">,
      relativePath: string,
      content: string,
    ) => Effect.Effect<MemoryKind, BotMemoryError>;
    readonly read: (
      bot: Pick<BotStore.StoredBot, "memoryRoot">,
      relativePath: string,
    ) => Effect.Effect<string | null, BotMemoryError>;
    readonly tidy: (
      bot: Pick<BotStore.StoredBot, "memoryRoot">,
    ) => Effect.Effect<{ readonly moved: number }, BotMemoryError>;
    readonly promptContext: (
      bot: Pick<BotStore.StoredBot, "memoryRoot" | "name" | "handle" | "rolePrompt">,
    ) => Effect.Effect<string, BotMemoryError>;
  }
>()("t3/bots/BotMemory") {}

const quote = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const resolve = (root: string, relativePath: string) => {
    const kind = memoryKind(relativePath);
    if (kind === null) return null;
    return { kind, absolute: path.join(root, relativePath) };
  };

  const write = Effect.fn("BotMemory.write")(function* (
    bot: Pick<BotStore.StoredBot, "memoryRoot">,
    relativePath: string,
    content: string,
  ) {
    const target = resolve(bot.memoryRoot, relativePath);
    if (target === null) {
      return yield* new BotMemoryError({ path: relativePath, reason: "invalid" });
    }
    yield* fs.makeDirectory(path.dirname(target.absolute), { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(target.absolute, content)),
      Effect.mapError((cause) => new BotMemoryError({ path: relativePath, reason: "io", cause })),
    );
    return target.kind;
  });

  const read = Effect.fn("BotMemory.read")(function* (
    bot: Pick<BotStore.StoredBot, "memoryRoot">,
    relativePath: string,
  ) {
    const target = resolve(bot.memoryRoot, relativePath);
    if (target === null) {
      return yield* new BotMemoryError({ path: relativePath, reason: "invalid" });
    }
    const exists = yield* fs
      .exists(target.absolute)
      .pipe(
        Effect.mapError((cause) => new BotMemoryError({ path: relativePath, reason: "io", cause })),
      );
    if (!exists) return null;
    return yield* fs
      .readFileString(target.absolute)
      .pipe(
        Effect.mapError((cause) => new BotMemoryError({ path: relativePath, reason: "io", cause })),
      );
  });

  const tidy = Effect.fn("BotMemory.tidy")(function* (bot: Pick<BotStore.StoredBot, "memoryRoot">) {
    const current = (yield* read(bot, "MEMORY.md")) ?? "";
    const archive = (yield* read(bot, "topics/memory-archive.md")) ?? "";
    const next = tidyMemory(current, archive);
    if (next.moved === 0) return { moved: 0 };
    yield* write(bot, "MEMORY.md", next.memory);
    yield* write(bot, "topics/memory-archive.md", next.archive);
    return { moved: next.moved };
  });

  const promptContext = Effect.fn("BotMemory.promptContext")(function* (
    bot: Pick<BotStore.StoredBot, "memoryRoot" | "name" | "handle" | "rolePrompt">,
  ) {
    const identity = yield* read(bot, "IDENTITY.md");
    const memory = yield* read(bot, "MEMORY.md");
    return [
      `<bot_persona name=${quote(bot.name)} handle=${quote(bot.handle)}>`,
      identity ?? bot.rolePrompt,
      memory === null || memory.trim() === "" ? "Memory: none yet." : memory,
      "Spoken lines stay to one or two sentences. Do not flirt. Details stay in the chat.",
      "</bot_persona>",
    ].join("\n\n");
  });

  return BotMemory.of({ write, read, tidy, promptContext });
});

export const layer = Layer.effect(BotMemory, make);
