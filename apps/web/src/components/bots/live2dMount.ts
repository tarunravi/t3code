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
  readonly canvas: HTMLCanvasElement;
  readonly modelUrl: string;
  readonly coreScriptUrl: string;
}): Promise<Live2DHandle | null> {
  const coreReady = await loadScript(input.coreScriptUrl);
  if (!coreReady) return null;
  try {
    const pixiSpecifier = "pixi.js";
    const pixi = (await import(/* @vite-ignore */ pixiSpecifier)) as {
      Application: new (options: {
        view: HTMLCanvasElement;
        backgroundAlpha: number;
        antialias: boolean;
      }) => {
        stage: { addChild: (child: unknown) => void };
        ticker: { maxFPS: number };
        destroy: (removeView?: boolean) => void;
      };
    };
    const runtime = globalThis as { PIXI?: unknown };
    runtime.PIXI = pixi;
    const displaySpecifier = "pixi-live2d-display/cubism4";
    const display = (await import(/* @vite-ignore */ displaySpecifier)) as {
      Live2DModel: { from: (url: string) => Promise<Live2DModelLike> };
    };
    const app = new pixi.Application({
      view: input.canvas,
      backgroundAlpha: 0,
      antialias: true,
    });
    // Live2D has to tick, so cap it. A full-rate ticker pegs high-refresh displays.
    app.ticker.maxFPS = 12;
    const model = await display.Live2DModel.from(input.modelUrl);
    app.stage.addChild(model);
    return {
      setExpression: (name) => {
        model.expression?.(name);
      },
      setMouth: (open) => {
        model.internalModel?.coreModel?.setParameterValueById?.(MOUTH_OPEN_PARAM, open);
      },
      destroy: () => app.destroy(true),
    };
  } catch {
    return null;
  }
}
