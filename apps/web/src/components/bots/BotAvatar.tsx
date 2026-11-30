import type { AvatarPose } from "@t3tools/bots/avatar";
import { avatarModelUrlPath } from "@t3tools/bots/avatarModel";
import { useEffect, useRef, useState } from "react";

import {
  fetchPrimaryEnvironment,
  primaryUrlNeedsBearer,
} from "~/environments/primary/primaryFetch";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

import type { BotCard } from "./botRegistry.ts";
import {
  mountLive2D,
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
 * The dock and the voice stage both use it. It fills its parent.
 */
export function BotAvatar(props: {
  readonly bot: BotCard;
  readonly pose: AvatarPose;
  readonly size?: "dock" | "stage";
  /** While the bot speaks, its mouth for each frame. */
  readonly mouth?: (() => MouthFrame | null) | null;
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
      setLive(true);
    });
    return () => {
      cancelled = true;
      handleRef.current?.destroy();
      handleRef.current = null;
      setLive(false);
    };
  }, [botHandle, modelPath, configuredCoreUrl, maxFps, stageRef, handleRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- points the model's mouth reader at the current clip
  useEffect(() => {
    mouthRef.current = mouth;
  }, [mouth, mouthRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the current expression onto the mounted model
  useEffect(() => {
    handleRef.current?.setExpression(pose.expression);
    handleRef.current?.setMouth(pose.mouthOpen);
  }, [pose.expression, pose.mouthOpen, handleRef]);

  const stage = props.size === "stage";
  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {live ? null : (
        <div
          className={
            stage
              ? "flex size-40 items-center justify-center rounded-full bg-muted"
              : "flex h-24 w-16 items-center justify-center rounded-full bg-muted"
          }
          data-expression={pose.expression}
          data-character={pose.character}
        >
          <span className={stage ? "text-4xl text-foreground" : "text-xs text-foreground"}>
            {bot.name.slice(0, 1)}
          </span>
        </div>
      )}
      <div ref={stageRef} className="absolute inset-0" data-bot-avatar-stage />
    </div>
  );
}
