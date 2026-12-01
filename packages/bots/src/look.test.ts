import { assert, describe, it } from "@effect/vitest";

import { BOT_COLORS, BOT_SHAPES, normalizeColor, normalizeShape } from "./look.ts";
import { handleFromName, parseBotSettingsPatch, parseNewBotInput } from "./settings.ts";

describe("bot look", () => {
  it("keeps a known shape and maps a legacy one", () => {
    assert.strictEqual(normalizeShape("Clover", "lumi"), "clover");
    assert.strictEqual(normalizeShape("hexagon", "lumi"), "hex");
    assert.strictEqual(normalizeShape(" diamond ", "lumi"), "gem");
  });

  it("falls back to one shape per seed", () => {
    const lumi = normalizeShape(undefined, "lumi");
    assert.include(BOT_SHAPES, lumi);
    assert.strictEqual(normalizeShape("spaceship", "lumi"), lumi);
    assert.strictEqual(normalizeShape(null, "lumi"), lumi);
    assert.notStrictEqual(normalizeShape(undefined, "kai"), undefined);
  });

  it("keeps a palette id and snaps a hex to the nearest palette colour", () => {
    assert.strictEqual(normalizeColor("Teal", "x").id, "teal");
    assert.strictEqual(normalizeColor("#2A92FE", "x").id, "blue");
    assert.strictEqual(normalizeColor("#2b90f0", "x").id, "blue");
    assert.strictEqual(normalizeColor("#fff", "x").id, "white");
    assert.strictEqual(normalizeColor("000000", "x").id, "black");
  });

  it("falls back to one colour per seed", () => {
    const kai = normalizeColor(undefined, "kai");
    assert.include(
      BOT_COLORS.map((color) => color.id),
      kai.id,
    );
    assert.strictEqual(normalizeColor("chartreuse", "kai"), kai);
  });
});

describe("bot look settings", () => {
  it("accepts a shape and colour, or null to clear", () => {
    assert.deepStrictEqual(parseBotSettingsPatch({ shape: " star ", color: "#ff0000" }), {
      ok: true,
      patch: { shape: "star", color: "#ff0000" },
    });
    assert.deepStrictEqual(parseBotSettingsPatch({ shape: null, color: null }), {
      ok: true,
      patch: { shape: null, color: null },
    });
  });

  it("refuses an empty, long or non-string look", () => {
    assert.isFalse(parseBotSettingsPatch({ shape: "" }).ok);
    assert.isFalse(parseBotSettingsPatch({ color: 7 }).ok);
    assert.isFalse(parseBotSettingsPatch({ color: "x".repeat(33) }).ok);
  });
});

describe("new bot input", () => {
  it("needs a one-line name and allows a look", () => {
    assert.deepStrictEqual(parseNewBotInput({ name: "  Nova ", shape: "gem", color: "pink" }), {
      ok: true,
      input: {
        name: "Nova",
        shape: "gem",
        color: "pink",
        characterMode: false,
        character: "custom",
      },
    });
    assert.deepStrictEqual(parseNewBotInput({ name: "Nova" }), {
      ok: true,
      input: { name: "Nova", characterMode: false, character: "custom" },
    });
    assert.isFalse(parseNewBotInput({ name: "  " }).ok);
    assert.isFalse(parseNewBotInput({ name: "a\nb" }).ok);
    assert.isFalse(parseNewBotInput({ name: "x".repeat(41) }).ok);
    assert.isFalse(parseNewBotInput({ name: "Nova", main: true }).ok);
    assert.isFalse(parseNewBotInput([]).ok);
  });

  it("takes a character preset only with Character Mode", () => {
    assert.deepStrictEqual(
      parseNewBotInput({ name: "Kai", characterMode: true, character: "kai" }),
      {
        ok: true,
        input: { name: "Kai", characterMode: true, character: "kai" },
      },
    );
    assert.isFalse(parseNewBotInput({ name: "Kai", character: "kai" }).ok);
    assert.isFalse(parseNewBotInput({ name: "Nova", characterMode: true, character: "mira" }).ok);
    assert.isFalse(parseNewBotInput({ name: "Nova", characterMode: "yes" }).ok);
  });

  it("derives a handle the bot routes accept", () => {
    assert.strictEqual(handleFromName("Nova Prime"), "nova-prime");
    assert.strictEqual(handleFromName("Zoë"), "zoe");
    assert.strictEqual(handleFromName("--Hi!!"), "hi");
    assert.strictEqual(handleFromName("日本"), "bot");
    assert.isAtMost(handleFromName("a".repeat(60)).length, 28);
  });
});
