import { normalizeColor, normalizeShape, type BotShape } from "@t3tools/bots/look";
import type { EnvironmentBotSummary } from "@t3tools/client-runtime/rpc";
import { useEffect } from "react";
import { View, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

const silhouettes: Record<BotShape, ViewStyle> = {
  hex: { width: 31, height: 31, borderRadius: 10, transform: [{ rotate: "30deg" }] },
  wedge: {
    width: 34,
    height: 32,
    borderRadius: 15,
    borderTopLeftRadius: 5,
    transform: [{ rotate: "-14deg" }],
  },
  squircle: { width: 36, height: 36, borderRadius: 12 },
  tablet: { width: 38, height: 28, borderRadius: 14, transform: [{ rotate: "-12deg" }] },
  pebble: { width: 34, height: 34, borderRadius: 17 },
  blob: { width: 36, height: 33, borderRadius: 18, borderBottomRightRadius: 9 },
  teardrop: { width: 34, height: 34, borderRadius: 17, borderTopRightRadius: 6 },
  cloud: { width: 38, height: 30, borderRadius: 16, borderBottomLeftRadius: 8 },
  gem: { width: 29, height: 29, borderRadius: 8, transform: [{ rotate: "45deg" }] },
  star: { width: 30, height: 30, borderRadius: 6, transform: [{ rotate: "20deg" }] },
  clover: {
    width: 35,
    height: 33,
    borderRadius: 15,
    borderTopLeftRadius: 8,
    borderBottomRightRadius: 8,
  },
  flower: { width: 36, height: 36, borderRadius: 14, transform: [{ rotate: "15deg" }] },
  burst: { width: 30, height: 30, borderRadius: 5, transform: [{ rotate: "-24deg" }] },
};

const BOB_DISTANCE_PX = 2.5;
const BOB_HALF_DURATION_MS = 650;
const BOB_EASING = Easing.inOut(Easing.quad);

function useWorkingBobStyle(working: boolean) {
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and stops the Reanimated loop when work or reduced motion changes
  useEffect(() => {
    progress.set(
      working && !reducedMotion
        ? withRepeat(
            withSequence(
              withTiming(1, {
                duration: BOB_HALF_DURATION_MS,
                easing: BOB_EASING,
                reduceMotion: ReduceMotion.System,
              }),
              withTiming(0, {
                duration: BOB_HALF_DURATION_MS,
                easing: BOB_EASING,
                reduceMotion: ReduceMotion.System,
              }),
            ),
            -1,
            false,
            undefined,
            ReduceMotion.System,
          )
        : withTiming(0, { duration: 120, reduceMotion: ReduceMotion.System }),
    );
    return () => cancelAnimation(progress);
  }, [progress, reducedMotion, working]);

  return useAnimatedStyle(() => ({
    transform: [{ translateY: -BOB_DISTANCE_PX * progress.value }],
  }));
}

/** A bot's shape and color as a small face; it bobs gently only while that bot works. */
export function BotMascot({
  bot,
  working = false,
}: {
  readonly bot: EnvironmentBotSummary;
  readonly working?: boolean;
}) {
  const shape = normalizeShape(bot.shape, bot.handle);
  const { fill, eye } = normalizeColor(bot.color, bot.handle);
  const bobStyle = useWorkingBobStyle(working);
  return (
    <Animated.View
      className="size-10 items-center justify-center"
      accessible={false}
      style={bobStyle}
    >
      <View className="absolute" style={[silhouettes[shape], { backgroundColor: fill }]} />
      <View className="flex-row gap-1">
        <View className="h-2.5 w-1.5 rounded-full" style={{ backgroundColor: eye }} />
        <View className="h-2.5 w-1.5 rounded-full" style={{ backgroundColor: eye }} />
      </View>
    </Animated.View>
  );
}
