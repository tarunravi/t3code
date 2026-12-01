import { describe, expect, it } from "@effect/vitest";
import {
  layerRemoteHttpClient,
  makeEnvironmentHttpApiGroupClient,
  makeEnvironmentHttpApiUrlBuilder,
} from "@t3tools/client-runtime/rpc";
import { BotId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { botForThread, botThreadPreview, isBotManagedThread } from "./botPresentation";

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

describe("bot thread presentation", () => {
  it("resolves the primary thread by ID and additional chats by their bot owner", () => {
    expect(botForThread([lumi, kai], { id: kai.threadId, source: {} })).toBe(kai);
    expect(
      botForThread([lumi, kai], {
        id: ThreadId.make("another-chat"),
        source: { managedByBotId: lumi.id },
      }),
    ).toBe(lumi);
    expect(
      botForThread([lumi, kai], { id: ThreadId.make("ordinary"), source: {} }),
    ).toBeUndefined();
  });

  it("keeps bot-managed chat presentation before the roster loads", () => {
    expect(isBotManagedThread({ id: ThreadId.make("bot-main:kai"), source: {} })).toBe(true);
    expect(isBotManagedThread({ id: kai.threadId, source: { managedByBotId: kai.id } })).toBe(true);
    expect(isBotManagedThread({ id: ThreadId.make("ordinary"), source: {} })).toBe(false);
  });

  it("turns multiline messages into row previews and skips empty messages", () => {
    expect(botThreadPreview({ text: "  Report ready.\n\n  See the attachment.  " })).toBe(
      "Report ready. See the attachment.",
    );
    expect(botThreadPreview({ text: " \n\t" })).toBeNull();
    expect(botThreadPreview(null)).toBeNull();
  });

  it.effect(
    "uses the bot roster, thread creation, and settings routes through the environment HTTP client",
    () =>
      Effect.gen(function* () {
        const baseUrl = "https://t3.example";
        const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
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
            return Response.json({ bot: { ...kai, preferredModel: model, defaultModel: model } });
          }
          return init?.method === "POST"
            ? Response.json({ threadId: "another-chat" }, { status: 201 })
            : Response.json({
                bots: [
                  { ...kai, shape: "tablet", color: "teal", modelPath: "/unused" },
                  { ...lumi, threadId: null },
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
        expect(archived).toBeUndefined();
        expect(roster.bots).toEqual([
          { ...kai, shape: "tablet", color: "teal" },
          { ...lumi, threadId: null },
        ]);
      }),
  );
});
