import { describe, expect, it } from "@effect/vitest";
import { BOT_COLORS } from "@t3tools/bots/look";
import {
  layerRemoteHttpClient,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
} from "@t3tools/client-runtime/rpc";
import { effectiveBotModel } from "@t3tools/client-runtime/state/models";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { BotId, EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DateTime from "effect/DateTime";

import { themeColorContrastRatio } from "../../lib/mobileTheme";
import {
  botChatAccent,
  botForThread,
  botNameColor,
  botRowIndicator,
  botRowTimestamp,
  botThreadPreview,
  isBotManagedThread,
  visibleChatBackgroundTasks,
} from "./botPresentation";

const kai = {
  id: BotId.make("kai"),
  threadId: ThreadId.make("primary-kai"),
  handle: "kai",
  name: "Kai",
  main: true,
};
const lumi = {
  id: BotId.make("lumi"),
  threadId: ThreadId.make("primary-lumi"),
  handle: "lumi",
  name: "Lumi",
  main: false,
};

const thread = (id: ThreadId, managedByBotId?: BotId) => ({
  id,
  source: { managedByBotId },
  lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
  delegatedFrom: null,
});

describe("bot thread presentation", () => {
  it("resolves the primary thread by ID and additional chats by their bot owner", () => {
    expect(botForThread([lumi, kai], thread(kai.threadId))).toBe(kai);
    expect(botForThread([lumi, kai], thread(ThreadId.make("another-chat"), lumi.id))).toBe(lumi);
    expect(botForThread([lumi, kai], thread(ThreadId.make("ordinary")))).toBeUndefined();
  });

  it("keeps bot-managed chat presentation before the roster loads", () => {
    expect(isBotManagedThread(thread(ThreadId.make("bot-main:kai")))).toBe(true);
    expect(isBotManagedThread(thread(kai.threadId, kai.id))).toBe(true);
    expect(isBotManagedThread(thread(ThreadId.make("ordinary")))).toBe(false);
  });

  it("shows only helpers when a bot has both a helper and shell work in the background", () => {
    const pendingBackgroundTasks = [
      { kind: "command", taskId: "command", description: "vp check" },
      { kind: "subagent", taskId: "helper", description: "Check the Notion guide" },
    ] as const;
    const tasks = visibleChatBackgroundTasks({
      ...thread(ThreadId.make("bot-main:kai")),
      pendingBackgroundTasks,
    });
    expect(presentPendingBackgroundWork(tasks)).toMatchObject({
      title: "Waiting · Check the Notion guide",
      items: [{ taskId: "helper" }],
    });
    expect(
      visibleChatBackgroundTasks({ ...thread(ThreadId.make("ordinary")), pendingBackgroundTasks }),
    ).toBe(pendingBackgroundTasks);
  });

  it("uses helper presentation for local and remote delegates with inherited bot ownership", () => {
    const helper = thread(ThreadId.make("helper"), kai.id);
    const local = {
      ...helper,
      lineage: {
        rootThreadId: kai.threadId,
        parentThreadId: kai.threadId,
        relationshipToParent: "subagent" as const,
      },
    };
    const remote = {
      ...helper,
      delegatedFrom: {
        environmentId: EnvironmentId.make("remote"),
        threadId: kai.threadId,
        title: kai.name,
      },
    };
    for (const child of [local, remote]) {
      expect(isBotManagedThread(child)).toBe(false);
      expect(botForThread([kai], child)).toBeUndefined();
    }
  });

  it("turns multiline messages into row previews and skips empty messages", () => {
    expect(botThreadPreview({ text: "  Report ready.\n\n  See the attachment.  " })).toBe(
      "Report ready. See the attachment.",
    );
    expect(botThreadPreview({ text: " \n\t" })).toBeNull();
    expect(botThreadPreview(null)).toBeNull();
  });

  it("dates a row by its latest message", () => {
    const updatedAt = DateTime.makeUnsafe("2026-12-02T17:57:00.000Z");
    expect(botRowTimestamp({ updatedAt })).toBe("2026-12-02T17:57:00.000Z");
    expect(botRowTimestamp(null)).toBeNull();
    expect(botRowTimestamp(undefined)).toBeNull();
  });

  it("marks a row that waits on the user ahead of one with an unread reply", () => {
    const shell = (overrides: Partial<Parameters<typeof botRowIndicator>[0] & object>) => ({
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      latestRun: null,
      lastVisitedAt: "2026-12-02T17:00:00.000Z",
      ...overrides,
    });
    const finished = {
      runId: "run-1",
      status: "completed",
      completedAt: "2026-12-02T17:30:00.000Z",
    } as unknown as NonNullable<Parameters<typeof botRowIndicator>[0]>["latestRun"];
    expect(botRowIndicator(undefined)).toBeNull();
    expect(botRowIndicator(shell({}))).toBeNull();
    expect(botRowIndicator(shell({ latestRun: finished }))).toBe("unread");
    expect(
      botRowIndicator(shell({ latestRun: finished, lastVisitedAt: "2026-12-02T18:00:00.000Z" })),
    ).toBeNull();
    expect(botRowIndicator(shell({ latestRun: finished, hasPendingUserInput: true }))).toBe(
      "attention",
    );
    expect(botRowIndicator(shell({ hasPendingApprovals: true }))).toBe("attention");
  });

  it("colours a bot chat's user bubbles with the bot, except colours that would vanish", () => {
    for (const { id, fill } of BOT_COLORS) {
      const accent = botChatAccent({ color: id, handle: "forge" });
      if (id === "black" || id === "white" || id === "gray") {
        expect(accent).toBeNull();
      } else {
        expect(accent?.fill).toBe(fill);
        expect(themeColorContrastRatio(accent!.foreground, fill), id).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(botNameColor({ color: "blue", handle: "minecraft" }, ["#000000"])).toBe("#2A92FE");
    expect(botNameColor({ color: "white", handle: "grok" }, ["#FFFFFF"])).toBeNull();
    const amber = botNameColor({ color: "amber", handle: "kai" }, ["#FFFFFF"]);
    expect(amber).not.toBeNull();
    expect(themeColorContrastRatio(amber!, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it.effect(
    "uses the bot roster, thread creation, and settings routes through the environment HTTP client",
    () =>
      Effect.gen(function* () {
        const baseUrl = "https://t3.example";
        const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
        const effectiveModel = { ...model, model: "gpt-5.5" };
        const requests: Array<readonly [string | undefined, string, string | null]> = [];
        const fetch: typeof globalThis.fetch = async (url, init) => {
          requests.push([
            init?.method,
            String(url),
            new Headers(init?.headers).get("authorization"),
          ]);
          if (init?.method === "DELETE") return new Response(null, { status: 204 });
          if (init?.method === "PATCH") {
            expect(await new Response(init.body).json()).toEqual({ preferredModel: model });
            return Response.json({
              bot: { ...kai, preferredModel: model, defaultModel: model, effectiveModel },
            });
          }
          return init?.method === "POST"
            ? Response.json({ threadId: "another-chat" }, { status: 201 })
            : Response.json({
                bots: [
                  { ...kai, shape: "tablet", color: "teal", modelPath: "/unused", effectiveModel },
                  { ...lumi, threadId: null, defaultModel: model },
                ],
              });
        };
        const params = { handle: kai.handle };
        const headers = { authorization: "Bearer test-session" };
        const [roster, created, saved, archived] = yield* Effect.gen(function* () {
          const client = yield* makeEnvironmentHttpApiGroupClient(baseUrl, "bots");
          return [
            yield* client.list({ headers }),
            yield* client.createThread({ headers, params }),
            yield* client.updateSettings({ headers, params, payload: { preferredModel: model } }),
            yield* client.archive({ headers, params }),
          ] as const;
        }).pipe(Effect.provide(layerRemoteHttpClient(fetch)));
        const urls = makeEnvironmentHttpApiUrlBuilder(baseUrl).bots;
        expect(requests).toEqual([
          ["GET", urls.list(), headers.authorization],
          ["POST", urls.createThread({ params }), headers.authorization],
          ["PATCH", urls.updateSettings({ params }), headers.authorization],
          ["DELETE", urls.archive({ params }), headers.authorization],
        ]);
        expect(created.threadId).toBe("another-chat");
        expect(saved.bot.preferredModel).toEqual(model);
        expect(saved.bot.defaultModel).toEqual(model);
        expect(effectiveBotModel(saved.bot)).toEqual(effectiveModel);
        expect(archived).toBeUndefined();
        expect(roster.bots).toEqual([
          { ...kai, shape: "tablet", color: "teal", effectiveModel },
          { ...lumi, threadId: null, defaultModel: model },
        ]);
        expect(roster.bots.map(effectiveBotModel)).toEqual([effectiveModel, model]);
      }),
  );
});
