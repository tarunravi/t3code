import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { BotCard } from "./botRegistry.ts";
import { botIsWorking, botPreview, mainFirst, withoutBotThreads } from "./botSidebar.logic.ts";

const thread = (input: {
  readonly botId?: string;
  readonly message?: { readonly text: string; readonly at: string };
  readonly running?: boolean;
  readonly archived?: boolean;
}) =>
  ({
    archivedAt: input.archived === true ? "2026-11-01T00:00:00.000Z" : null,
    deletedAt: null,
    runtime:
      input.running === true
        ? { status: "running", activeRunId: "run-1", providerInstanceId: "grok" }
        : null,
    source: {
      managedByBotId: input.botId,
      latestVisibleMessage:
        input.message === undefined
          ? null
          : {
              id: "m",
              role: "assistant",
              text: input.message.text,
              updatedAt: DateTime.makeUnsafe(input.message.at),
            },
    },
  }) as unknown as EnvironmentThreadShell;

describe("botPreview", () => {
  it("shows the newest message across the bot's threads on one line", () => {
    const threads = [
      thread({ botId: "kai", message: { text: "older", at: "2026-11-29T10:00:00.000Z" } }),
      thread({
        botId: "kai",
        message: { text: "**Done.**\n\nThe `build` passes.", at: "2026-11-30T10:00:00.000Z" },
      }),
      thread({ botId: "lumi", message: { text: "not Kai", at: "2026-11-30T11:00:00.000Z" } }),
      thread({
        botId: "kai",
        archived: true,
        message: { text: "archived", at: "2026-11-30T12:00:00.000Z" },
      }),
    ];
    expect(botPreview(threads, "kai")).toBe("Done. The build passes.");
  });

  it("is null before the bot's first message", () => {
    expect(botPreview([thread({ botId: "kai" })], "kai")).toBeNull();
  });
});

describe("botIsWorking", () => {
  it("is true only while one of the bot's own threads runs", () => {
    const threads = [thread({ botId: "kai" }), thread({ botId: "lumi", running: true })];
    expect(botIsWorking(threads, "lumi")).toBe(true);
    expect(botIsWorking(threads, "kai")).toBe(false);
  });
});

describe("mainFirst", () => {
  it("puts the main bot first and keeps the rest in order", () => {
    const bots = [
      { id: "a", main: false },
      { id: "b", main: false },
      { id: "c", main: true },
    ] as BotCard[];
    expect(mainFirst(bots).map((bot) => bot.id)).toEqual(["c", "a", "b"]);
  });
});

describe("withoutBotThreads", () => {
  const shell = (id: string, managedByBotId?: string) => ({ id, source: { managedByBotId } });

  it("drops threads a bot manages and keeps the rest", () => {
    const threads = [shell("plain"), shell("kai-thread", "kai"), shell("other")];
    expect(withoutBotThreads(threads, []).map((thread) => thread.id)).toEqual(["plain", "other"]);
  });

  it("drops a bot's main thread even when it predates managedByBotId", () => {
    const threads = [shell("plain"), shell("lumi-main")];
    expect(
      withoutBotThreads(threads, [{ threadId: "lumi-main" }, { threadId: null }]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["plain"]);
  });
});
