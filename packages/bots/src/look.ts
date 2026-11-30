// Shape ids and palette from Rakazo (https://github.com/elie222/rakazo, packages/core/src/bot-avatar-shapes.ts
// and packages/core/src/bot-avatar-colors.ts), Copyright 2026 Rakazo contributors, licensed under the Apache
// License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Changes: the normalisation follows the
// SlingBot bots registry (legacy shape ids, nearest palette colour for a hex, a fallback seeded by the bot).

/** Picker order, matching Rakazo's Create New Bot sheet. */
export const BOT_SHAPES = [
  "hex",
  "wedge",
  "squircle",
  "tablet",
  "pebble",
  "blob",
  "teardrop",
  "cloud",
  "gem",
  "star",
  "clover",
  "flower",
  "burst",
] as const;
export type BotShape = (typeof BOT_SHAPES)[number];

/** Picker order: dark to warm to cool, then neutrals. `eye` keeps the face readable on `fill`. */
export const BOT_COLORS = [
  { id: "black", fill: "#1C1C1E", eye: "#FFFFFF" },
  { id: "brown", fill: "#A27952", eye: "#FFFFFF" },
  { id: "red", fill: "#FF3E51", eye: "#FFFFFF" },
  { id: "orange", fill: "#FF781C", eye: "#FFFFFF" },
  { id: "amber", fill: "#FFAF38", eye: "#141414" },
  { id: "green", fill: "#00C972", eye: "#FFFFFF" },
  { id: "teal", fill: "#1CC3B0", eye: "#FFFFFF" },
  { id: "blue", fill: "#2A92FE", eye: "#FFFFFF" },
  { id: "purple", fill: "#A97EFE", eye: "#FFFFFF" },
  { id: "pink", fill: "#FF5EB1", eye: "#FFFFFF" },
  { id: "gray", fill: "#94A3B8", eye: "#FFFFFF" },
  { id: "white", fill: "#FFFFFF", eye: "#141414" },
] as const;
export type BotColor = (typeof BOT_COLORS)[number];
export type BotColorId = BotColor["id"];

/** Shape ids from before the registry adopted Rakazo's set, and their closest Rakazo shape. */
const LEGACY_SHAPES: Record<string, BotShape> = {
  square: "squircle",
  circle: "pebble",
  triangle: "wedge",
  heart: "clover",
  hexagon: "hex",
  diamond: "gem",
};

/** A stable index for `seed`, so a bot without a look always gets the same one. */
function seededIndex(seed: string, count: number): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % count;
}

/** A Rakazo shape id for `shape`: as is, mapped from a legacy id, or picked from `seed`. */
export function normalizeShape(shape: string | null | undefined, seed: string): BotShape {
  const lowered = shape?.trim().toLowerCase() ?? "";
  const known = BOT_SHAPES.find((option) => option === lowered);
  if (known !== undefined) return known;
  return LEGACY_SHAPES[lowered] ?? BOT_SHAPES[seededIndex(seed, BOT_SHAPES.length)]!;
}

function rgb(hex: string): readonly [number, number, number] | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(hex.trim())?.[1];
  if (digits === undefined) return null;
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The palette colour for `color`: a palette id, the nearest to a hex, or picked from `seed`. */
export function normalizeColor(color: string | null | undefined, seed: string): BotColor {
  const lowered = color?.trim().toLowerCase() ?? "";
  const byId = BOT_COLORS.find((option) => option.id === lowered);
  if (byId !== undefined) return byId;
  const target = rgb(lowered);
  if (target === null) return BOT_COLORS[seededIndex(seed, BOT_COLORS.length)]!;
  let best: BotColor = BOT_COLORS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const option of BOT_COLORS) {
    const [r, g, b] = rgb(option.fill)!;
    // "Redmean" weighting is closer to perceived difference than plain RGB distance.
    const redMean = (r + target[0]) / 2;
    const distance =
      (2 + redMean / 256) * (r - target[0]) ** 2 +
      4 * (g - target[1]) ** 2 +
      (2 + (255 - redMean) / 256) * (b - target[2]) ** 2;
    if (distance < bestDistance) [best, bestDistance] = [option, distance];
  }
  return best;
}
