/**
 * Serves a Live2D model's authenticated, already fetched files to pixi-live2d-display. Its
 * `url.resolve` mangles blob URLs (`blob:t3code://app/x` → `blob:t3code//app/x`), so the
 * loader must never be handed one for an XHR.
 */

/** pixi-live2d-display's loader context, as far as this middleware reads and writes it. */
export interface Live2DLoaderContext {
  readonly settings?: object;
  readonly url: string;
  readonly type: XMLHttpRequestResponseType;
  result?: unknown;
}

export type Live2DLoaderMiddleware = (
  context: Live2DLoaderContext,
  next: () => Promise<void>,
) => Promise<void> | void;

/** Fetched file bytes by the path the model settings use, per settings object. */
export type PreloadedFiles = WeakMap<object, ReadonlyMap<string, ArrayBuffer>>;

function decode(bytes: ArrayBuffer, type: XMLHttpRequestResponseType): unknown {
  switch (type) {
    case "json":
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    case "text":
      return new TextDecoder().decode(bytes);
    case "blob":
      return new Blob([bytes]);
    default:
      // Cubism takes ownership of a moc buffer, so every load gets its own copy.
      return bytes.slice(0);
  }
}

/** Answers loads for preloaded settings; any other load goes on to the library's XHR. */
export function preloadedFilesMiddleware(files: PreloadedFiles): Live2DLoaderMiddleware {
  return (context, next) => {
    const bytes = context.settings === undefined ? undefined : files.get(context.settings);
    const file = bytes?.get(context.url);
    if (file === undefined) return next();
    context.result = decode(file, context.type);
  };
}

/** A URL reduced to its scheme and path, so a log line never carries a token or query. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/u, 1)[0] ?? "";
  }
}

/** The URL a pixi-live2d-display or fetch failure names, if any. */
export function failedUrl(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { url, event } = error as { url?: unknown; event?: { target?: { src?: unknown } } };
  if (typeof url === "string") return redactUrl(url);
  const src = event?.target?.src;
  return typeof src === "string" ? redactUrl(src) : undefined;
}
