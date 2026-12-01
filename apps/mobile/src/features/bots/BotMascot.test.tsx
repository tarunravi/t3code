import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  reducedMotion: false,
  setValues: [] as Array<unknown>,
}));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));

vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  return {
    default: {
      View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
    },
    cancelAnimation: () => {},
    Easing: {
      inOut: (easing: unknown) => easing,
      quad: (value: number) => value,
    },
    ReduceMotion: { System: "system" },
    useAnimatedStyle: (updater: () => unknown) => updater(),
    useReducedMotion: () => harness.reducedMotion,
    useSharedValue: <T,>(initial: T) =>
      useState(() => ({
        value: initial,
        set: (next: T) => {
          harness.setValues.push(next);
        },
      }))[0],
    withRepeat: (...args: ReadonlyArray<unknown>) => ({ kind: "repeat", args }),
    withSequence: (...args: ReadonlyArray<unknown>) => ({ kind: "sequence", args }),
    withTiming: (value: unknown, config: unknown) => ({ kind: "timing", value, config }),
  };
});

import { BotMascot } from "./BotMascot";

const bot = {
  id: "bot-1",
  handle: "kai",
  name: "Kai",
  main: false,
  threadId: null,
  shape: "hex",
  color: "teal",
} as EnvironmentBotSummary;

function renderMascot(input: { readonly working: boolean; readonly reducedMotion: boolean }) {
  harness.reducedMotion = input.reducedMotion;
  harness.setValues = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<BotMascot bot={bot} working={input.working} />));
  const animation = harness.setValues.at(-1);
  act(() => root.unmount());
  return animation;
}

it("starts the bob only while the bot works", () => {
  expect(renderMascot({ working: true, reducedMotion: false })).toMatchObject({ kind: "repeat" });
  expect(renderMascot({ working: false, reducedMotion: false })).toMatchObject({
    kind: "timing",
    value: 0,
  });
});

it("keeps the avatar still when reduced motion is on", () => {
  expect(renderMascot({ working: true, reducedMotion: true })).toMatchObject({
    kind: "timing",
    value: 0,
  });
});
