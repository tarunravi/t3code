import { BOT_COLORS, BOT_SHAPES } from "@t3tools/bots/look";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { BotMascot } from "./BotMascot.tsx";

/** The 13 shapes in the chosen colour, then the 12 palette swatches. */
export function BotLookPicker(props: {
  readonly shape: string;
  readonly color: string;
  readonly onShapeChange: (shape: string) => void;
  readonly onColorChange: (color: string) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={gt("Shape")}>
        {BOT_SHAPES.map((shape) => (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={shape === props.shape}
            aria-label={gt("Shape {shape}", { shape })}
            className={cn("rounded p-0.5 hover:bg-accent/60", shape === props.shape && "bg-accent")}
            onClick={() => props.onShapeChange(shape)}
          >
            <BotMascot shape={shape} color={props.color} size={18} />
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={gt("Color")}>
        {BOT_COLORS.map((color) => (
          <button
            key={color.id}
            type="button"
            role="radio"
            aria-checked={color.id === props.color}
            aria-label={gt("Color {color}", { color: color.id })}
            className={cn(
              "size-4 rounded-full border border-border ring-offset-1 ring-offset-background",
              color.id === props.color && "ring-2 ring-foreground/60",
            )}
            style={{ backgroundColor: color.fill }}
            onClick={() => props.onColorChange(color.id)}
          />
        ))}
      </div>
    </div>
  );
}
