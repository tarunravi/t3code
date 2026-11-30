import { PRIMARY_LOCAL_ENVIRONMENT_ID, type DesktopBridge } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";

import { __resetDesktopPrimaryAuthForTests } from "./desktopAuth";
import { fetchPrimaryEnvironment, primaryUrlNeedsBearer } from "./primaryFetch";

function stubWindow(value: object) {
  Object.defineProperty(globalThis, "window", { configurable: true, value });
}

function stubDesktopWindow() {
  stubWindow({
    location: { origin: "t3code://app" },
    desktopBridge: {
      getLocalEnvironmentBootstraps: () => [
        {
          id: PRIMARY_LOCAL_ENVIRONMENT_ID,
          label: "Local environment",
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
        },
      ],
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBearerToken: () => Promise.resolve("desktop-bearer-token"),
    } as unknown as DesktopBridge,
  });
}

function sentRequest(fetchMock: ReturnType<typeof vi.fn>): Request {
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  return new Request(url, init);
}

describe("fetchPrimaryEnvironment", { concurrent: false }, () => {
  afterEach(() => {
    __resetDesktopPrimaryAuthForTests();
    Reflect.deleteProperty(globalThis, "window");
    vi.unstubAllGlobals();
  });

  it("sends the desktop bearer token without cookies", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    stubDesktopWindow();

    await fetchPrimaryEnvironment("http://127.0.0.1:3773/api/bots", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
    });

    const request = sentRequest(fetchMock);
    expect(request.headers.get("authorization")).toBe("Bearer desktop-bearer-token");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.credentials).toBe("omit");
    expect(primaryUrlNeedsBearer("http://127.0.0.1:3773/api/bots/lumi/avatar/a.model3.json")).toBe(
      true,
    );
  });

  it("keeps the bearer token off other origins", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    stubDesktopWindow();

    await fetchPrimaryEnvironment("https://cdn.example.com/live2dcubismcore.min.js");

    expect(sentRequest(fetchMock).headers.get("authorization")).toBeNull();
    expect(primaryUrlNeedsBearer("https://cdn.example.com/live2dcubismcore.min.js")).toBe(false);
  });

  it("uses the session cookie for a same-origin browser primary", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    stubWindow({
      location: { href: "http://127.0.0.1:3773/", origin: "http://127.0.0.1:3773" },
    });

    await fetchPrimaryEnvironment("http://127.0.0.1:3773/api/bots");

    const request = sentRequest(fetchMock);
    expect(request.credentials).toBe("include");
    expect(request.headers.get("authorization")).toBeNull();
    expect(primaryUrlNeedsBearer("http://127.0.0.1:3773/api/bots")).toBe(false);
  });
});
