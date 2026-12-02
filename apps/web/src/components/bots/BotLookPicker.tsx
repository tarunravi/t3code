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
    <div className="@container/bot-look flex min-w-0 flex-col gap-2">
      <div
        className="grid w-fit max-w-full grid-cols-5 gap-1 @min-[13.75rem]/bot-look:grid-cols-7"
        role="radiogroup"
        aria-label={gt("Shape")}
      >
        {BOT_SHAPES.map((shape) => (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={shape === props.shape}
            aria-label={gt("Shape {shape}", { shape })}
            className={cn(
              "grid h-7 w-7 max-w-full place-items-center rounded-md hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
              shape === props.shape && "bg-accent",
            )}
            onClick={() => props.onShapeChange(shape)}
          >
            <BotMascot shape={shape} color={props.color} size={18} />
          </button>
        ))}
      </div>
      <div
        className="grid w-fit max-w-full grid-cols-6 items-center gap-1 @min-[17.75rem]/bot-look:grid-cols-12"
        role="radiogroup"
        aria-label={gt("Color")}
      >
        {BOT_COLORS.map((color) => (
          <button
            key={color.id}
            type="button"
            role="radio"
            aria-checked={color.id === props.color}
            aria-label={gt("Color {color}", { color: color.id })}
            className={cn(
              "size-5 max-w-full rounded-full border border-border ring-offset-1 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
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
