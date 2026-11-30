import { assert, describe, it } from "@effect/vitest";

import { characterFromActivity, poseForActivity, type ThreadActivity } from "./avatar.ts";
import { contractDiffViolations, persistenceTouched } from "./seam.ts";
import { hatchRoutineId, parseHatchRoutineId } from "./hatch.ts";
import { avatarFileAllowed, parseBotHttpPath } from "./httpPath.ts";
import { mouthOpenFromSamples } from "./lipSync.ts";
import { memoryKind, nightlyReviewProposal, tidyMemory } from "./memoryPath.ts";
import { mentionedHandles } from "./mentions.ts";
import { parseBotSettingsPatch } from "./settings.ts";
import { botVoice, charAt, MAX_SPOKEN_CHARS, mouthShapeFor, spokenText } from "./voice.ts";
import {
  avatarModelPath,
  avatarModelUrlPath,
  KAI_AVATAR_MODEL_PATH,
  LUMI_AVATAR_MODEL_PATH,
} from "./avatarModel.ts";
import { admitTokens, billableTokens, sealedAllows } from "./policy.ts";

const idle: ThreadActivity = {
  status: "idle",
  activityRunStatus: null,
  pendingRequestKind: null,
  pendingBackgroundWork: false,
  lastErrorClass: null,
  assistantFinishedAtMs: null,
  lastActivityAtMs: 0,
};

describe("bot avatar", () => {
  it("maps orchestrator activity onto character states", () => {
    const now = 100_000;
    assert.strictEqual(characterFromActivity(idle, now), "idle");
    assert.strictEqual(
      characterFromActivity({ ...idle, status: "running", activityRunStatus: "running" }, now),
      "thinking",
    );
    assert.strictEqual(
      characterFromActivity({ ...idle, lastErrorClass: "provider_error" }, now),
      "error",
    );
    assert.strictEqual(
      characterFromActivity({ ...idle, assistantFinishedAtMs: now - 1_000 }, now),
      "speaking",
    );
    assert.strictEqual(
      poseForActivity(
        { ...idle, status: "running", activityRunStatus: "running", pendingBackgroundWork: true },
        now,
      ).expression,
      "focused",
    );
    assert.strictEqual(
      poseForActivity({ ...idle, pendingRequestKind: "user_input" }, now).expression,
      "questioning",
    );
    assert.strictEqual(
      poseForActivity(
        { ...idle, lastErrorClass: "usage_limit", status: "running", activityRunStatus: "running" },
        now,
      ).expression,
      "apologetic",
    );
    assert.strictEqual(
      poseForActivity({ ...idle, lastActivityAtMs: now - 11 * 60_000 }, now).expression,
      "sleepy",
    );
  });

  it("treats lip sync as a loudness stub", () => {
    assert.strictEqual(mouthOpenFromSamples(new Float32Array()), 0);
    assert.strictEqual(mouthOpenFromSamples(new Float32Array([0, 0])), 0);
    assert.strictEqual(mouthOpenFromSamples(new Float32Array([1, -1])), 1);
  });
});

describe("bot memory and hatch", () => {
  it("accepts R3 memory kinds and AGENTS.md", () => {
    assert.strictEqual(memoryKind("IDENTITY.md"), "identity");
    assert.strictEqual(memoryKind("MEMORY.md"), "memory");
    assert.strictEqual(memoryKind("AGENTS.md"), "persona");
    assert.strictEqual(memoryKind("topics/recent-activity.md"), "topic");
    assert.strictEqual(memoryKind("playbooks/friction-scan.md"), "playbook");
    assert.strictEqual(memoryKind("../MEMORY.md"), null);
    assert.strictEqual(memoryKind("topics/../MEMORY.md"), null);
  });

  it("archives overflow and only proposes a nightly review", () => {
    const bullets = Array.from({ length: 80 }, (_, index) => `- note ${index} ${"x".repeat(80)}`);
    const tidy = tidyMemory(`${bullets.join("\n")}\n`, "");
    assert.isTrue(tidy.moved > 0);
    assert.isTrue(new TextEncoder().encode(tidy.memory).byteLength <= 4_096 + 64);
    assert.isTrue(tidy.archive.includes("- note"));
    const small = "- one\n";
    assert.strictEqual(tidyMemory(small, "").moved, 0);
    assert.isNull(nightlyReviewProposal(small));
    assert.isTrue(
      nightlyReviewProposal(`${bullets.slice(0, 8).join("\n")}\n`)?.includes("not applied"),
    );
  });

  it("namespaces hatch routine ids", () => {
    assert.strictEqual(hatchRoutineId("bot_1", "friction-scan"), "hatch:bot_1:friction-scan");
    assert.deepStrictEqual(parseHatchRoutineId("hatch:bot_1:friction-scan"), {
      botId: "bot_1",
      slug: "friction-scan",
    });
    assert.isNull(parseHatchRoutineId("other:bot_1:friction-scan"));
    assert.throws(() => hatchRoutineId("bot_1", "Not A Slug"));
  });
});

describe("bot policy", () => {
  it("caps tokens per bot and seals tools", () => {
    assert.deepStrictEqual(admitTokens({ used: 10, cap: null, adding: 100 }), { ok: true });
    assert.deepStrictEqual(admitTokens({ used: 10, cap: 20, adding: 5 }), { ok: true });
    assert.deepStrictEqual(admitTokens({ used: 10, cap: 20, adding: 11 }), { ok: false });
    assert.isTrue(sealedAllows("bash", null));
    assert.isTrue(sealedAllows("memory_read", ["memory_read"]));
    assert.isFalse(sealedAllows("bash", ["memory_read"]));
    assert.isFalse(sealedAllows("bash", []));
  });

  it("reads @handles and ignores email", () => {
    assert.deepStrictEqual(mentionedHandles("ask @lumi and @kai, not dev@lumi.dev"), [
      "lumi",
      "kai",
    ]);
  });
});

describe("bot token counts", () => {
  it("adds input and output, and otherwise the usedTokens delta", () => {
    assert.strictEqual(
      billableTokens({ usedTokens: 90, inputTokens: 40, outputTokens: 7 }, 80),
      47,
    );
    assert.strictEqual(billableTokens({ usedTokens: 90 }, 80), 10);
    assert.strictEqual(billableTokens({ usedTokens: 90, inputTokens: 3 }, null), 90);
    assert.strictEqual(billableTokens({ usedTokens: 10 }, 40), 0);
  });
});

describe("bot avatar model", () => {
  it("defaults Lumi and Kai, leaves others unset, and lets a setting or env name the file", () => {
    assert.strictEqual(
      avatarModelPath({ handle: "lumi", configured: null, env: {} }),
      LUMI_AVATAR_MODEL_PATH,
    );
    assert.strictEqual(
      avatarModelPath({ handle: "kai", configured: null, env: {} }),
      KAI_AVATAR_MODEL_PATH,
    );
    assert.strictEqual(avatarModelPath({ handle: "nova", configured: null, env: {} }), null);
    assert.strictEqual(
      avatarModelPath({
        handle: "kai",
        configured: null,
        env: { T3_BOT_AVATAR_MODEL_KAI: "avatar/kai/model3.json" },
      }),
      "avatar/kai/model3.json",
    );
    assert.strictEqual(
      avatarModelPath({
        handle: "lumi",
        configured: "avatar/custom/model3.json",
        env: { T3_BOT_AVATAR_MODEL_LUMI: "avatar/env/model3.json" },
      }),
      "avatar/custom/model3.json",
    );
    assert.strictEqual(
      avatarModelPath({
        handle: "lumi",
        configured: LUMI_AVATAR_MODEL_PATH,
        env: { T3_BOT_AVATAR_MODEL_LUMI: "avatar/env/model3.json" },
      }),
      "avatar/env/model3.json",
    );
  });
});

describe("bot seam", () => {
  it("rejects persistence edits and unrelated contract lines", () => {
    assert.deepStrictEqual(persistenceTouched(["apps/server/src/bots/BotDatabase.ts"]), []);
    assert.deepStrictEqual(
      persistenceTouched(["apps/server/src/persistence/Migrations/099_Bots.ts"]),
      ["apps/server/src/persistence/Migrations/099_Bots.ts"],
    );
    const diff = [
      "diff --git a/packages/contracts/src/baseSchemas.ts b/packages/contracts/src/baseSchemas.ts",
      "--- a/packages/contracts/src/baseSchemas.ts",
      "+++ b/packages/contracts/src/baseSchemas.ts",
      "+/** A bot id. */",
      '+export const BotId = makeEntityId("BotId");',
      "+export type BotId = typeof BotId.Type;",
      "diff --git a/packages/contracts/src/orchestrationV2.ts b/packages/contracts/src/orchestrationV2.ts",
      "+  managedByBotId: Schema.optional(BotId),",
      "+  title: Schema.String,",
    ].join("\n");
    assert.deepStrictEqual(contractDiffViolations(diff), [
      "packages/contracts/src/orchestrationV2.ts: title: Schema.String,",
    ]);
  });

  it("serves only avatar files under a handle", () => {
    assert.deepStrictEqual(parseBotHttpPath("/api/bots"), { kind: "list" });
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/lumi/avatar/model/model3.json"), {
      kind: "avatar",
      handle: "lumi",
      relativePath: "model/model3.json",
    });
    assert.isTrue(avatarFileAllowed("live2dcubismcore.min.js"));
    assert.isNull(parseBotHttpPath("/api/bots/lumi/avatar/../../bots.sqlite"));
    assert.isNull(parseBotHttpPath("/api/bots/lumi/avatar/core.html"));
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/lumi/mcp"), { kind: "mcp", handle: "lumi" });
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/kai"), { kind: "bot", handle: "kai" });
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/kai/threads"), {
      kind: "threads",
      handle: "kai",
    });
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/kai/speech"), {
      kind: "speech",
      handle: "kai",
    });
    assert.deepStrictEqual(parseBotHttpPath("/api/bots/lumi/transcribe"), {
      kind: "transcribe",
      handle: "lumi",
    });
    assert.isNull(parseBotHttpPath("/api/bots/Not%20A%20Handle"));
  });
});

describe("bot avatar URL", () => {
  it("serves bot-relative paths from the avatar route without doubling avatar/", () => {
    assert.strictEqual(
      avatarModelUrlPath("lumi", LUMI_AVATAR_MODEL_PATH),
      "/api/bots/lumi/avatar/model/model3.json",
    );
    assert.strictEqual(
      avatarModelUrlPath("kai", "./avatar/kai/model3.json"),
      "/api/bots/kai/avatar/kai/model3.json",
    );
    assert.strictEqual(
      avatarModelUrlPath("kai", "rig/kai.model3.json"),
      "/api/bots/kai/avatar/rig/kai.model3.json",
    );
    assert.strictEqual(
      avatarModelUrlPath("lumi", "https://cdn.example/lumi/model3.json"),
      "https://cdn.example/lumi/model3.json",
    );
  });
});

describe("bot settings patch", () => {
  it("accepts the three settings, null clears, and refuses the rest", () => {
    assert.deepStrictEqual(
      parseBotSettingsPatch({
        preferredModel: { instanceId: "grok", model: "grok-4.7" },
        dailyTokenCap: 200000,
        modelPath: "avatar/model/model3.json",
      }),
      {
        ok: true,
        patch: {
          preferredModel: { instanceId: "grok", model: "grok-4.7" },
          dailyTokenCap: 200000,
          modelPath: "avatar/model/model3.json",
        },
      },
    );
    assert.deepStrictEqual(
      parseBotSettingsPatch({ preferredModel: null, dailyTokenCap: null, modelPath: null }),
      { ok: true, patch: { preferredModel: null, dailyTokenCap: null, modelPath: null } },
    );
    assert.isFalse(parseBotSettingsPatch({ sealed: false }).ok);
    assert.isFalse(parseBotSettingsPatch({ dailyTokenCap: -1 }).ok);
    assert.isFalse(parseBotSettingsPatch({ dailyTokenCap: 1.5 }).ok);
    assert.isFalse(parseBotSettingsPatch({ preferredModel: { instanceId: "grok" } }).ok);
    assert.isFalse(parseBotSettingsPatch({ modelPath: "../../secrets" }).ok);
    assert.isFalse(parseBotSettingsPatch({ modelPath: "/etc/passwd" }).ok);
    assert.isFalse(parseBotSettingsPatch([]).ok);
    assert.deepStrictEqual(parseBotSettingsPatch({ main: true }), {
      ok: true,
      patch: { main: true },
    });
    assert.isFalse(parseBotSettingsPatch({ main: false }).ok);
  });
});

describe("bot voice", () => {
  it("uses the configured voice, then the bot's default, then eve", () => {
    assert.strictEqual(botVoice("lumi", null), "ara");
    assert.strictEqual(botVoice("kai", undefined), "rex");
    assert.strictEqual(botVoice("kai", "sal"), "sal");
    assert.strictEqual(botVoice("nova", null), "eve");
    assert.strictEqual(botVoice("kai", "Not A Voice"), "rex");
    assert.deepStrictEqual(parseBotSettingsPatch({ voice: "leo" }), {
      ok: true,
      patch: { voice: "leo" },
    });
    assert.deepStrictEqual(parseBotSettingsPatch({ voice: null }), {
      ok: true,
      patch: { voice: null },
    });
    assert.isFalse(parseBotSettingsPatch({ voice: "../x" }).ok);
  });

  it("reads the reply, not its markdown, and caps the length", () => {
    assert.strictEqual(
      spokenText(
        "**Done.** See [the docs](https://x.test).\n```ts\nconst a = 1;\n```\n- `pnpm` works",
      ),
      "Done. See the docs. pnpm works",
    );
    const long = "Short sentence. ".repeat(80);
    const spoken = spokenText(long);
    assert.isAtMost(spoken.length, MAX_SPOKEN_CHARS);
    assert.isTrue(spoken.endsWith("."));
  });

  it("finds the spoken letter and shapes the mouth", () => {
    const stamps = {
      chars: ["H", "o", "m"],
      times: [
        [0, 0.1],
        [0.1, 0.2],
        [0.25, 0.3],
      ] as const,
    };
    assert.strictEqual(charAt(stamps, 0.15), "o");
    assert.isNull(charAt(stamps, 0.22));
    assert.isBelow(mouthShapeFor("o").form, 0);
    assert.isAbove(mouthShapeFor("e").form, 0);
    assert.isBelow(mouthShapeFor("m").openScale, 0.1);
  });
});
