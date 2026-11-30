import { VISEME_PARAMS, VOWEL_VISEMES, type VowelViseme } from "@t3tools/bots/voice";
import { rigExpressionFor } from "@t3tools/bots/avatar";
import { MOUTH_FORM_PARAM, MOUTH_OPEN_PARAM } from "@t3tools/bots/lipSync";

import {
  failedUrl,
  preloadedFilesMiddleware,
  type PreloadedFiles,
} from "./live2dPreloadedFiles.ts";

/** Mouth for the current frame: `open` 0..1, `form` -1 (round) to 1 (wide). */
export interface MouthFrame {
  readonly open: number;
  readonly form: number;
  /** Weight of each Cubism vowel shape (ParamA, ParamI, ...), 0 to 1. */
  readonly vowels?: Readonly<Record<VowelViseme, number>>;
}

/** Where the character looks: x and y from -1 (left, down) to 1 (right, up); 0, 0 is ahead. */
export interface GazePoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Procedural movement for one frame, on top of the rig's motions. `parameters`
 * are added to the rig's values before physics runs, so hair and cloth follow.
 * `lift` raises the figure by that fraction of its height; `squash` scales it
 * vertically (1 is none).
 */
export interface ProceduralFrame {
  readonly parameters?: Readonly<Record<string, number>>;
  readonly lift?: number;
  readonly squash?: number;
}

/** A figure's box in CSS pixels inside the container. */
export interface FigureBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * `upper-body` is the VTuber crop the chat uses. `full` shows the whole figure,
 * bottom-anchored with headroom for a jump, for the desktop pet.
 */
export type Live2DFraming = "upper-body" | "full";

export interface Live2DHandle {
  /** Shows the pose expression, or the closest one the rig has. */
  readonly setExpression: (name: string) => void;
  /**
   * Plays a motion group by name (`Wave`, `Nod`) over the idle loop. Resolves
   * false when the rig has no such group or the motion did not start.
   */
  readonly playMotion: (group: string) => Promise<boolean>;
  /** The rig's motion groups, for example to check that it can wave. */
  readonly motionGroups: readonly string[];
  /** Read every frame after motions, before physics. Null stops it. */
  readonly setProceduralSource: (source: (() => ProceduralFrame | null) | null) => void;
  /** The drawn figure's box, for hit-testing. */
  readonly figureBounds: () => FigureBounds | null;
  /** Stops drawing and animating until resumed, so a hidden or idle figure costs nothing. */
  readonly setPaused: (paused: boolean) => void;
  readonly setMaxFps: (fps: number) => void;
  readonly setMouth: (open: number) => void;
  /**
   * Read every frame after motions run, so speech wins over the idle motion's
   * mouth. Null hands the mouth back to the rig.
   */
  readonly setMouthSource: (source: (() => MouthFrame | null) | null) => void;
  /** Read every frame; the rig eases its head and eyes toward the point. Null leaves them be. */
  readonly setGazeSource: (source: (() => GazePoint | null) | null) => void;
  /** Refits the figure after its container changes size. */
  readonly resize: () => void;
  readonly destroy: () => void;
}

interface CoreModelLike {
  setParameterValueById?: (id: string, value: number) => void;
  getModel?: () => {
    readonly drawables?: {
      readonly parentPartIndices?: ArrayLike<number>;
      readonly opacities?: ArrayLike<number>;
    };
    readonly parts?: { readonly ids?: ArrayLike<string> };
  };
}

interface Live2DModelLike {
  expression?: (name: string) => unknown;
  motion?: (group: string, index?: number, priority?: number) => Promise<boolean> | unknown;
  autoUpdate?: boolean;
  internalModel?: {
    coreModel?: CoreModelLike & {
      addParameterValueById?: (id: string, value: number) => void;
    };
    settings?: {
      expressions?: ReadonlyArray<{ readonly Name?: string; readonly name?: string }>;
      motions?: Readonly<Record<string, unknown>>;
    };
    updateNaturalMovements?: (dt: number, now: number) => void;
    originalWidth?: number;
    getDrawableIDs?: () => string[];
    getDrawableBounds?: (index: number) => { x: number; y: number; width: number; height: number };
    on?: (event: string, listener: () => void) => void;
    focusController?: { focus: (x: number, y: number, instant?: boolean) => void };
  };
}

/** How much of the figure's height fits the dock: 1.7 shows about the top 59%. */
const UPPER_BODY_ZOOM = 1.7;
/** Full framing leaves this share of the height above the head, so a jump stays inside. */
const FULL_HEADROOM = 0.18;
/** Each side keeps this share of the width clear, so spread arms and their sway never touch the edge. */
const SIDE_MARGIN = 0.06;
/** pixi-live2d-display's MotionPriority.FORCE: interrupts the idle loop and any one-shot. */
const MOTION_PRIORITY_FORCE = 3;

const HEAD_PART = /Part(?:Face|Head)$/u;
const HEAD_DRAWABLE = /face|head|eye|brow|nose|mouth/iu;

/** psd2live part ids are `modifier:m1:<hex of "shared/part:PartFace">`. */
function partName(id: string): string {
  const hex = /^modifier:m1:([0-9a-f]+)$/iu.exec(id)?.[1];
  if (hex === undefined) return id;
  let text = "";
  for (let index = 0; index + 1 < hex.length; index += 2) {
    text += String.fromCharCode(Number.parseInt(hex.slice(index, index + 2), 16));
  }
  return text;
}

/**
 * Horizontal centre of the face in model canvas units, or null. Framing on the
 * canvas centre put a rig whose coat or hair is wider on one side (Kai) off
 * centre; framing on the face keeps every bot's head in the middle.
 */
function faceCentreX(model: Live2DModelLike): number | null {
  const internal = model.internalModel;
  const ids = internal?.getDrawableIDs?.() ?? [];
  const bounds = internal?.getDrawableBounds;
  if (bounds === undefined || ids.length === 0) return null;
  const raw = internal?.coreModel?.getModel?.();
  const parents = raw?.drawables?.parentPartIndices;
  const partIds = raw?.parts?.ids;
  const picked: number[] = [];
  for (let index = 0; index < ids.length; index += 1) {
    const parent = parents?.[index];
    const part = parent === undefined || partIds === undefined ? undefined : partIds[parent];
    if (part !== undefined && HEAD_PART.test(partName(part))) picked.push(index);
  }
  if (picked.length === 0) {
    ids.forEach((id, index) => {
      if (HEAD_DRAWABLE.test(id)) picked.push(index);
    });
  }
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const index of picked) {
    const box = bounds.call(internal, index);
    if (!Number.isFinite(box.x) || box.width <= 0) continue;
    left = Math.min(left, box.x);
    right = Math.max(right, box.x + box.width);
  }
  return Number.isFinite(left) && Number.isFinite(right) ? (left + right) / 2 : null;
}

/**
 * Half the drawn figure's width around `centreX`, in model canvas units, from
 * the visible drawables (arms included), or null when the rig reports no bounds.
 * The canvas width is no guide: it can be narrower than spread arms.
 */
function figureHalfWidth(model: Live2DModelLike, centreX: number): number | null {
  const internal = model.internalModel;
  const ids = internal?.getDrawableIDs?.() ?? [];
  const bounds = internal?.getDrawableBounds;
  if (bounds === undefined || ids.length === 0) return null;
  const opacities = internal?.coreModel?.getModel?.()?.drawables?.opacities;
  let half = 0;
  for (let index = 0; index < ids.length; index += 1) {
    if (opacities !== undefined && (opacities[index] ?? 1) < 0.05) continue;
    const box = bounds.call(internal, index);
    if (!Number.isFinite(box.x) || !(box.width > 0)) continue;
    half = Math.max(half, centreX - box.x, box.x + box.width - centreX);
  }
  return half > 0 ? half : null;
}

/**
 * Starts a rig motion group over the idle loop. False when the rig has no such
 * group or the motion did not start; a rig error never escapes.
 */
export async function startRigMotion(
  model: Pick<Live2DModelLike, "motion">,
  groups: readonly string[],
  group: string,
): Promise<boolean> {
  if (!groups.includes(group)) return false;
  try {
    return (await model.motion?.(group, 0, MOTION_PRIORITY_FORCE)) === true;
  } catch {
    return false;
  }
}

/** Fetches a protected asset, e.g. with the desktop bearer token that tags cannot send. */
export type AssetFetch = (url: string) => Promise<Response>;

/** Where a mount failed and why, so the cause reaches a log instead of only a placeholder. */
export interface Live2DFailure {
  readonly stage: "core" | "model";
  readonly message: string;
  /** The file that failed, scheme and path only. */
  readonly url?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : String(error);
}

/** Resolves null once Cubism Core is ready, or the reason it is not. */
function loadScript(src: string, fetchAsset: AssetFetch | undefined): Promise<string | null> {
  const runtime = globalThis as { Live2DCubismCore?: unknown };
  if (runtime.Live2DCubismCore !== undefined) return Promise.resolve(null);
  if (fetchAsset !== undefined) {
    return (async () => {
      try {
        const response = await fetchAsset(src);
        if (!response.ok) return `${src}: ${response.status} ${response.statusText}`;
        // The fetched source runs inline: the desktop CSP allows inline scripts, not blob: ones.
        // An inline script reports its own errors to window, not to appendChild.
        let scriptError: string | null = null;
        const onError = (event: ErrorEvent) => {
          scriptError = event.message;
        };
        const onViolation = (event: SecurityPolicyViolationEvent) => {
          scriptError = `blocked by the content security policy (${event.violatedDirective})`;
        };
        globalThis.addEventListener("error", onError);
        document.addEventListener("securitypolicyviolation", onViolation);
        const script = document.createElement("script");
        script.textContent = await response.text();
        script.dataset.t3CubismCore = "1";
        try {
          document.head.appendChild(script);
        } finally {
          globalThis.removeEventListener("error", onError);
          document.removeEventListener("securitypolicyviolation", onViolation);
        }
        if (runtime.Live2DCubismCore !== undefined) return null;
        // oxlint-disable-next-line t3code/no-untranslated-copy -- diagnostic for the server log
        return `Cubism Core did not start: ${scriptError ?? "Live2DCubismCore is undefined"}`;
      } catch (error) {
        // oxlint-disable-next-line t3code/no-untranslated-copy -- diagnostic for the server log
        return `Cubism Core did not load: ${errorMessage(error)}`;
      }
    })();
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.t3CubismCore = "1";
    script.onload = () =>
      resolve(
        runtime.Live2DCubismCore !== undefined
          ? null
          : "Cubism Core did not start: Live2DCubismCore is undefined",
      );
    script.onerror = () => resolve(`${src}: the script failed to load`);
    document.head.appendChild(script);
  });
}

async function fetchFile(fetchAsset: AssetFetch, url: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetchAsset(url);
  } catch (error) {
    throw Object.assign(new Error(`fetch failed: ${errorMessage(error)}`), { url });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`${response.status} ${response.statusText}`.trim()), { url });
  }
  return response;
}

const preloadedFiles: PreloadedFiles = new WeakMap();
let preloadedLoaderInstalled = false;

/**
 * Model settings whose files were all fetched with the authenticated fetch. The Live2D loader
 * fetches files with XHR and textures with `<img>`, and neither can send a bearer token, so a
 * loader middleware serves the fetched bytes and textures load from blob URLs that skip the
 * library's URL resolver.
 */
async function loadAuthenticatedModelSettings(
  modelUrl: string,
  fetchAsset: AssetFetch,
  objectUrls: string[],
) {
  const { Cubism4ModelSettings, Live2DLoader } = await import("pixi-live2d-display/cubism4");
  if (!preloadedLoaderInstalled) {
    Live2DLoader.middlewares.unshift(preloadedFilesMiddleware(preloadedFiles) as never);
    preloadedLoaderInstalled = true;
  }
  const json = (await (await fetchFile(fetchAsset, modelUrl)).json()) as Record<string, unknown>;
  const settings = new Cubism4ModelSettings({ ...json, url: modelUrl } as never);
  const textures = new Set(settings.textures);
  const bytes = new Map<string, ArrayBuffer>();
  const textureUrls = new Map<string, string>();
  await Promise.all(
    [...new Set(settings.getDefinedFiles())].map(async (file) => {
      const response = await fetchFile(fetchAsset, settings.resolveURL(file));
      if (textures.has(file)) {
        const objectUrl = URL.createObjectURL(await response.blob());
        objectUrls.push(objectUrl);
        textureUrls.set(file, objectUrl);
      } else {
        bytes.set(file, await response.arrayBuffer());
      }
    }),
  );
  preloadedFiles.set(settings, bytes);
  const resolveModelUrl = settings.resolveURL.bind(settings);
  // Only textures still resolve to a URL; everything else is answered by the middleware.
  settings.resolveURL = (path: string) => textureUrls.get(path) ?? resolveModelUrl(path);
  return settings;
}

/**
 * Loads a model3.json at runtime. Cubism Core is a script the user fetches;
 * this build does not vendor that binary. Without Core or the model, the
 * caller keeps the placeholder face.
 */
export async function mountLive2D(input: {
  /**
   * Each mount draws into its own new canvas inside this element. Reusing one
   * canvas failed: destroying the app removed it and lost its WebGL context,
   * so a remount (a settings save, collapse and expand) drew nothing.
   */
  readonly container: HTMLElement;
  readonly modelUrl: string;
  readonly coreScriptUrl: string;
  /** The voice stage draws faster so the mouth keeps up with speech. */
  readonly maxFps?: number;
  /** Set when the Cubism Core script needs an authenticated fetch. */
  readonly fetchCoreScript?: AssetFetch | undefined;
  /** Set when the model and its files need an authenticated fetch. */
  readonly fetchModelFile?: AssetFetch | undefined;
  /** Hears why the mount gave up, so the caller can log the real cause. */
  readonly onFailure?: ((failure: Live2DFailure) => void) | undefined;
  /** Defaults to the upper-body crop. */
  readonly framing?: Live2DFraming;
}): Promise<Live2DHandle | null> {
  const coreFailure = await loadScript(input.coreScriptUrl, input.fetchCoreScript);
  if (coreFailure !== null) {
    console.warn("The bot avatar could not load; keeping the placeholder.", coreFailure);
    input.onFailure?.({ stage: "core", message: coreFailure });
    return null;
  }
  const objectUrls: string[] = [];
  const revokeObjectUrls = () => {
    for (const objectUrl of objectUrls.splice(0)) URL.revokeObjectURL(objectUrl);
  };
  try {
    // Real imports so Vite bundles them. A bare specifier hidden behind
    // `@vite-ignore` never resolves in the browser, so the model never loaded.
    const pixi = await import("pixi.js");
    // Pixi compiles shader uniform sync with `new Function`, which the desktop CSP forbids
    // (no 'unsafe-eval'), so the renderer threw before the model was ever fetched.
    const { install: installWithoutEval } = await import("@pixi/unsafe-eval");
    installWithoutEval(pixi);
    const runtime = globalThis as { PIXI?: unknown };
    runtime.PIXI = pixi;
    const { Live2DModel } = await import("pixi-live2d-display/cubism4");
    Live2DModel.registerTicker(pixi.Ticker);
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 h-full w-full";
    const app = new pixi.Application({
      view: canvas,
      width: Math.max(1, input.container.clientWidth),
      height: Math.max(1, input.container.clientHeight),
      backgroundAlpha: 0,
      antialias: true,
      // Draw at the screen's pixel density so the face stays sharp on Retina.
      resolution: globalThis.devicePixelRatio || 1,
      autoDensity: true,
    });
    // Live2D has to tick, so cap it. A full-rate ticker pegs high-refresh displays.
    app.ticker.maxFPS = input.maxFps ?? 12;
    const source =
      input.fetchModelFile === undefined
        ? input.modelUrl
        : await loadAuthenticatedModelSettings(input.modelUrl, input.fetchModelFile, objectUrls);
    // The gaze source steers the head; the library's own pointer tracking would fight it.
    const model = (await Live2DModel.from(source, {
      autoInteract: false,
    })) as unknown as Live2DModelLike & {
      width: number;
      height: number;
      scale: { set: (value: number) => void };
      anchor: { set: (x: number, y: number) => void };
      position: { set: (x: number, y: number) => void };
    };
    model.anchor.set(0.5, 0);
    const internalWidth = model.internalModel?.originalWidth ?? 0;
    const face = faceCentreX(model);
    const naturalHeight = model.height;
    const naturalWidth = model.width;
    const halfWidth = internalWidth > 0 ? figureHalfWidth(model, face ?? internalWidth / 2) : null;
    const full = input.framing === "full";
    let baseX = 0;
    let baseY = 0;
    let baseScale = 1;
    let procedural: (() => ProceduralFrame | null) | null = null;
    // Upper body: head to hips fills the height, centred on the face, top-aligned; the container
    // clips the rest. Full: the whole figure stands on the bottom edge with headroom for a jump.
    const fitFigure = () => {
      const width = Math.max(1, input.container.clientWidth);
      const height = Math.max(1, input.container.clientHeight);
      app.renderer.resize(width, height);
      const heightScale = full
        ? (height * (1 - FULL_HEADROOM)) / naturalHeight
        : (height * UPPER_BODY_ZOOM) / naturalHeight;
      // A narrow container scales the figure down so both hands stay inside, with margin.
      const widthScale =
        halfWidth === null
          ? Number.POSITIVE_INFINITY
          : (width * (0.5 - SIDE_MARGIN)) / (halfWidth * (naturalWidth / internalWidth));
      baseScale = Math.min(heightScale, widthScale);
      model.scale.set(baseScale);
      const shift =
        face === null || internalWidth <= 0
          ? 0
          : (face - internalWidth / 2) * (model.width / internalWidth);
      baseX = width / 2 - shift;
      baseY = full ? height - naturalHeight * baseScale : height * 0.02;
      model.position.set(baseX, baseY);
    };
    fitFigure();
    app.stage.addChild(model as never);
    input.container.appendChild(canvas);
    const expressionNames = (model.internalModel?.settings?.expressions ?? [])
      .map((entry) => entry.Name ?? entry.name)
      .filter((name): name is string => typeof name === "string");
    const motionGroups = Object.keys(model.internalModel?.settings?.motions ?? {});
    // Procedural offsets go in after the rig saves its parameters and before physics, like the
    // gaze: physics sees them, so hair and cloth follow, and they never accumulate across frames.
    const internal = model.internalModel;
    const naturalMovements = internal?.updateNaturalMovements?.bind(internal);
    if (internal !== undefined && naturalMovements !== undefined) {
      internal.updateNaturalMovements = (dt, now) => {
        naturalMovements(dt, now);
        const frame = procedural?.();
        const core = internal.coreModel;
        for (const [id, value] of Object.entries(frame?.parameters ?? {})) {
          core?.addParameterValueById?.(id, value);
        }
        const lift = frame?.lift ?? 0;
        const squash = frame?.squash ?? 1;
        const scaled = model as unknown as {
          scale: { set: (x: number, y: number) => void };
        };
        scaled.scale.set(baseScale * (2 - squash), baseScale * squash);
        // Squash keeps the feet on the ground: the top comes down, the bottom stays.
        const drawnHeight = naturalHeight * baseScale;
        model.position.set(baseX, baseY + drawnHeight * (1 - squash) - drawnHeight * lift);
      };
    }
    let gazeSource: (() => GazePoint | null) | null = null;
    let mouthSource: (() => MouthFrame | null) | null = null;
    model.internalModel?.on?.("beforeModelUpdate", () => {
      const gaze = gazeSource?.();
      if (gaze !== null && gaze !== undefined) {
        model.internalModel?.focusController?.focus(gaze.x, gaze.y);
      }
      const frame = mouthSource?.();
      if (frame === null || frame === undefined) return;
      const core = model.internalModel?.coreModel;
      core?.setParameterValueById?.(MOUTH_OPEN_PARAM, frame.open);
      core?.setParameterValueById?.(MOUTH_FORM_PARAM, frame.form);
      if (frame.vowels === undefined) return;
      for (const vowel of VOWEL_VISEMES) {
        core?.setParameterValueById?.(VISEME_PARAMS[vowel], frame.vowels[vowel]);
      }
    });
    return {
      setMouthSource: (source) => {
        mouthSource = source;
      },
      setGazeSource: (source) => {
        gazeSource = source;
      },
      resize: fitFigure,
      setExpression: (name) => {
        const shown = rigExpressionFor(name, expressionNames);
        if (shown !== null) model.expression?.(shown);
      },
      motionGroups,
      playMotion: (group) => startRigMotion(model, motionGroups, group),
      setProceduralSource: (source) => {
        procedural = source;
      },
      figureBounds: () => {
        const bounds = (
          model as unknown as {
            getBounds?: () => { x: number; y: number; width: number; height: number };
          }
        ).getBounds?.();
        if (bounds === undefined || !(bounds.width > 0)) return null;
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      },
      setPaused: (paused) => {
        model.autoUpdate = !paused;
        if (paused) app.ticker.stop();
        else app.ticker.start();
      },
      setMaxFps: (fps) => {
        app.ticker.maxFPS = fps;
      },
      setMouth: (open) => {
        model.internalModel?.coreModel?.setParameterValueById?.(MOUTH_OPEN_PARAM, open);
      },
      // Removes this mount's own canvas. The next mount makes a fresh one.
      destroy: () => {
        app.destroy(true, { children: true });
        revokeObjectUrls();
      },
    };
  } catch (error) {
    revokeObjectUrls();
    console.warn("The bot avatar could not load; keeping the placeholder.", error);
    const url = failedUrl(error);
    input.onFailure?.({
      stage: "model",
      message: errorMessage(error),
      ...(url === undefined ? {} : { url }),
    });
    return null;
  }
}
