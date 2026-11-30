import { readDesktopPrimaryBearerToken } from "./desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "./target";

function primaryOrigin(): string {
  return new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin;
}

function isPrimaryOrigin(url: string): boolean {
  return URL.parse(url)?.origin === primaryOrigin();
}

/** A browser served by the primary environment authenticates with its session cookie. */
export function isSameOriginBrowserPrimary(): boolean {
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !window.location.origin.startsWith("http")
  ) {
    return false;
  }

  return primaryOrigin() === window.location.origin;
}

/**
 * Whether a request to `url` must carry the primary environment's bearer token. Tags such as
 * `<script src>` cannot send it, so such a URL has to be fetched instead.
 */
export function primaryUrlNeedsBearer(url: string): boolean {
  return !isSameOriginBrowserPrimary() && isPrimaryOrigin(url);
}

/**
 * `fetch` authenticated the way the primary HTTP layer authenticates RPC: the session cookie for
 * a same-origin browser, otherwise the desktop bearer token. The token never leaves the primary
 * origin.
 */
export async function fetchPrimaryEnvironment(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  if (isSameOriginBrowserPrimary()) {
    return fetch(url, { ...init, credentials: "include" });
  }
  const headers = new Headers(init.headers);
  if (isPrimaryOrigin(url)) {
    const bearerToken = await readDesktopPrimaryBearerToken();
    if (bearerToken) headers.set("authorization", `Bearer ${bearerToken}`);
  }
  return fetch(url, { ...init, headers, credentials: "omit" });
}
