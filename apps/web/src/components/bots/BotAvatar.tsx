import { rigMotionFor, type AvatarPose } from "@t3tools/bots/avatar";
import { avatarModelUrlPath } from "@t3tools/bots/avatarModel";
import { useEffect, useRef, useState } from "react";

import {
  fetchPrimaryEnvironment,
  primaryUrlNeedsBearer,
} from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { observeResize } from "~/lib/observeResize";

import { BotMascot } from "./BotMascot.tsx";
import type { BotCard } from "./botRegistry.ts";
import {
  mountLive2D,
  type GazePoint,
  type Live2DFailure,
  type Live2DHandle,
  type MouthFrame,
} from "./live2dMount.ts";

/** Sends a mount failure to the server log; the desktop renderer's console is not kept anywhere. */
function reportAvatarFailure(handle: string, failure: Live2DFailure) {
  void fetchPrimaryEnvironment(
    resolvePrimaryEnvironmentHttpUrl(`/api/bots/${handle}/avatar-error`),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(failure),
    },
  ).catch(() => undefined);
}

/**
 * A bot's Live2D model, or a plain face until Cubism Core and the model load.
 * The character panel and the voice stage both use it. It fills its parent.
 */
export function BotAvatar(props: {
  readonly bot: BotCard;
  readonly pose: AvatarPose;
  readonly size?: "dock" | "stage";
  /** While the bot speaks, its mouth for each frame. */
  readonly mouth?: (() => MouthFrame | null) | null;
  /** Read every frame: where the character looks. */
  readonly gaze?: (() => GazePoint | null) | null;
}) {
  const { bot, pose } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<Live2DHandle | null>(null);
  const [live, setLive] = useState(false);
  // Remount only when the model itself changes, not on every registry reload.
  const botHandle = bot.handle;
  const modelPath = bot.modelPath;
  const configuredCoreUrl = bot.coreScriptUrl;
  const maxFps = props.size === "stage" ? 30 : 12;
  const mouth = props.mouth ?? null;
  const mouthRef = useRef(mouth);
  const gaze = props.gaze ?? null;
  const gazeRef = useRef(gaze);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the Cubism canvas against the model URL
  useEffect(() => {
    const container = stageRef.current;
    if (container === null || modelPath === null) return;
    const modelUrlPath = avatarModelUrlPath(botHandle, modelPath);
    const modelUrl = modelUrlPath.startsWith("/")
      ? resolvePrimaryEnvironmentHttpUrl(modelUrlPath)
      : modelUrlPath;
    const coreScriptUrl =
      configuredCoreUrl ??
      resolvePrimaryEnvironmentHttpUrl(`/api/bots/${botHandle}/avatar/live2dcubismcore.min.js`);
    let cancelled = false;
    let stopResize: (() => void) | null = null;
    const authenticatedFetch = (url: string) =>
      primaryUrlNeedsBearer(url) ? fetchPrimaryEnvironment : undefined;
    void mountLive2D({
      container,
      modelUrl,
      coreScriptUrl,
      maxFps,
      fetchCoreScript: authenticatedFetch(coreScriptUrl),
      fetchModelFile: authenticatedFetch(modelUrl),
      onFailure: (failure) => {
        if (!cancelled) reportAvatarFailure(botHandle, failure);
      },
    }).then((handle) => {
      if (cancelled || handle === null) {
        handle?.destroy();
        return;
      }
      handleRef.current = handle;
      // A stable reader, so a new clip never needs a remount.
      handle.setMouthSource(() => mouthRef.current?.() ?? null);
      handle.setGazeSource(() => gazeRef.current?.() ?? null);
      // A resized panel refits the figure instead of stretching the canvas.
      stopResize = observeResize(container, () => handle.resize());
      setLive(true);
    });
    return () => {
      cancelled = true;
      stopResize?.();
      handleRef.current?.destroy();
      handleRef.current = null;
      setLive(false);
    };
  }, [botHandle, modelPath, configuredCoreUrl, maxFps, stageRef, handleRef, mouthRef, gazeRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- points the model's mouth and gaze readers at the current sources
  useEffect(() => {
    mouthRef.current = mouth;
    gazeRef.current = gaze;
  }, [mouth, mouthRef, gaze, gazeRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the current expression onto the mounted model
  useEffect(() => {
    // Also runs once the model mounts, so its first face is the current one.
    if (!live) return;
    handleRef.current?.setExpression(pose.expression);
    handleRef.current?.setMouth(pose.mouthOpen);
  }, [pose.expression, pose.mouthOpen, handleRef, live]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the pose's motion once on the mounted model when it changes
  useEffect(() => {
    const handle = handleRef.current;
    if (!live || handle === null) return;
    const group = rigMotionFor(pose.motion, handle.motionGroups);
    if (group !== null) void handle.playMotion(group);
  }, [pose.motion, handleRef, live]);

  const stage = props.size === "stage";
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {live ? null : (
        // Until the Live2D model loads, or when the bot has none, its mascot stands in.
        <div data-expression={pose.expression} data-character={pose.character}>
          <BotMascot shape={bot.shape} color={bot.color} size={stage ? 160 : 96} />
        </div>
      )}
      <div ref={stageRef} className="absolute inset-0" data-bot-avatar-stage />
    </div>
  );
}
