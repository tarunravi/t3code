import { MOUTH_OPEN_PARAM } from "@t3tools/bots/lipSync";

export interface Live2DHandle {
  readonly setExpression: (name: string) => void;
  readonly setMouth: (open: number) => void;
  readonly destroy: () => void;
}

interface Live2DModelLike {
  expression?: (name: string) => unknown;
  motion?: (group: string) => unknown;
  internalModel?: {
    coreModel?: { setParameterValueById?: (id: string, value: number) => void };
  };
}

/** How much of the figure's height fits the dock: 1.7 shows about the top 59%. */
const UPPER_BODY_ZOOM = 1.7;

function loadScript(src: string): Promise<boolean> {
  const runtime = globalThis as { Live2DCubismCore?: unknown };
  if (runtime.Live2DCubismCore !== undefined) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.t3CubismCore = "1";
    script.onload = () => resolve(runtime.Live2DCubismCore !== undefined);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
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
}): Promise<Live2DHandle | null> {
  const coreReady = await loadScript(input.coreScriptUrl);
  if (!coreReady) return null;
  try {
    // Real imports so Vite bundles them. A bare specifier hidden behind
    // `@vite-ignore` never resolves in the browser, so the model never loaded.
    const pixi = await import("pixi.js");
    const runtime = globalThis as { PIXI?: unknown };
    runtime.PIXI = pixi;
    const { Live2DModel } = await import("pixi-live2d-display/cubism4");
    Live2DModel.registerTicker(pixi.Ticker);
    const width = Math.max(1, input.container.clientWidth);
    const height = Math.max(1, input.container.clientHeight);
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 h-full w-full";
    const app = new pixi.Application({
      view: canvas,
      width,
      height,
      backgroundAlpha: 0,
      antialias: true,
      // Draw at the screen's pixel density so the face stays sharp on Retina.
      resolution: globalThis.devicePixelRatio || 1,
      autoDensity: true,
    });
    // Live2D has to tick, so cap it. A full-rate ticker pegs high-refresh displays.
    app.ticker.maxFPS = 12;
    const model = (await Live2DModel.from(input.modelUrl)) as unknown as Live2DModelLike & {
      width: number;
      height: number;
      scale: { set: (value: number) => void };
      anchor: { set: (x: number, y: number) => void };
      position: { set: (x: number, y: number) => void };
    };
    // VTuber framing: head to hips fills the dock height, centred, top-aligned.
    // The rest of the figure is clipped by the dock.
    const fit = (height * UPPER_BODY_ZOOM) / model.height;
    model.scale.set(fit);
    model.anchor.set(0.5, 0);
    model.position.set(width / 2, height * 0.02);
    app.stage.addChild(model as never);
    input.container.appendChild(canvas);
    return {
      setExpression: (name) => {
        model.expression?.(name);
      },
      setMouth: (open) => {
        model.internalModel?.coreModel?.setParameterValueById?.(MOUTH_OPEN_PARAM, open);
      },
      // Removes this mount's own canvas. The next mount makes a fresh one.
      destroy: () => app.destroy(true, { children: true }),
    };
  } catch (error) {
    console.warn("The bot avatar could not load; keeping the placeholder.", error);
    return null;
  }
}
