// Ported from Rakazo's BotMascot (https://github.com/elie222/rakazo, packages/ui-web/src/bot-mascot.tsx and
// packages/core/src/bot-avatar-colors.ts) by way of SlingBot, Copyright 2026 Rakazo contributors, licensed
// under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Changes: shapes keyed
// by shape id, colors resolved from the shared palette by id or hex, data attributes in place of class names,
// and only the one-shot pop animation (no idle loop); a hover hop and a rhythmic hop while the bot works.
import { BOT_COLORS } from "@t3tools/bots/look";

import { cn } from "~/lib/utils";

import "./BotMascot.css";
import { BOT_AVATAR_CENTER, BOT_AVATAR_VIEWBOX, BOT_SHAPE_PATHS } from "./botAvatarShapes";

function look(shape: string, color: string) {
  const path = BOT_SHAPE_PATHS[shape.toLowerCase()] ?? BOT_SHAPE_PATHS.hex!;
  const lowered = color.toLowerCase();
  const palette = BOT_COLORS.find(
    (option) => option.id === lowered || option.fill.toLowerCase() === lowered,
  );
  return { path, fill: palette?.fill ?? color, eye: palette?.eye ?? "#FFFFFF", id: palette?.id };
}

/**
 * The colour a bot's name is written in: its mascot's fill. Black and white
 * would vanish on one of the themes, so those names use the text colour.
 */
export function botNameColor(color: string): string | undefined {
  const { fill, id } = look("hex", color);
  return id === "black" || id === "white" ? undefined : fill;
}

/**
 * A bot's mascot: its shape in its color with a two-eye face. Pops when the look changes, hops once
 * when the link or button holding it is hovered, and keeps hopping while `working`.
 */
export function BotMascot({
  shape,
  color,
  size,
  working = false,
  className,
}: {
  readonly shape: string;
  readonly color: string;
  readonly size: number;
  readonly working?: boolean;
  readonly className?: string;
}) {
  const { path, fill, eye: eyeColor, id } = look(shape, color);
  // Small icons need bolder eyes to still read as a face.
  const eye = size < 64 ? 1.4 : 1;
  return (
    <svg
      viewBox={BOT_AVATAR_VIEWBOX}
      width={size}
      height={size}
      aria-hidden
      className={cn("shrink-0 overflow-visible", className)}
      data-bot-mascot
      data-color={id}
      data-working={working}
    >
      <g key={`${shape}-${color}`} data-bot-mascot-pop>
        <path data-bot-mascot-shape d={path} fill={fill} />
        <g fill={eyeColor}>
          {[-30, 30].map((dx) => (
            <ellipse
              key={dx}
              cx={BOT_AVATAR_CENTER + dx}
              cy={BOT_AVATAR_CENTER - 12}
              rx={12 * eye}
              ry={20 * eye}
              transform={`rotate(-14 ${BOT_AVATAR_CENTER + dx} ${BOT_AVATAR_CENTER - 12})`}
            />
          ))}
        </g>
      </g>
    </svg>
  );
}
