import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { BotCard } from "./botRegistry.ts";
import { botIsWorking, botPreview, mainFirst } from "./botSidebar.logic.ts";

const thread = (input: {
  readonly botId?: string;
  readonly message?: { readonly text: string; readonly at: string };
  readonly status?:
    | "preparing"
    | "queued"
    | "starting"
    | "running"
    | "waiting"
    | "idle"
    | "completed"
    | "failed";
  readonly archived?: boolean;
  readonly deleted?: boolean;
}) =>
  ({
    archivedAt: input.archived === true ? "2026-11-01T00:00:00.000Z" : null,
    deletedAt: input.deleted === true ? "2026-11-01T00:00:00.000Z" : null,
    runtime:
      input.status === undefined
        ? null
        : { status: input.status, activeRunId: "run-1", providerInstanceId: "grok" },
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
  it.each(["preparing", "queued", "starting", "running", "waiting"] as const)(
    "is true while one of the bot's own threads is %s",
    (status) => {
      expect(botIsWorking([thread({ botId: "kai", status })], "kai")).toBe(true);
    },
  );

  it.each(["idle", "completed", "failed"] as const)(
    "is false once the bot's thread is %s",
    (status) => {
      expect(botIsWorking([thread({ botId: "kai", status })], "kai")).toBe(false);
    },
  );

  it("ignores other bots and archived or deleted threads", () => {
    const threads = [
      thread({ botId: "lumi", status: "running" }),
      thread({ botId: "kai", status: "running", archived: true }),
      thread({ botId: "kai", status: "running", deleted: true }),
    ];
    expect(botIsWorking(threads, "kai")).toBe(false);
    expect(botIsWorking(threads, "lumi")).toBe(true);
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
