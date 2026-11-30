import { describe, expect, it } from "vite-plus/test";

import {
  failedUrl,
  preloadedFilesMiddleware,
  redactUrl,
  type Live2DLoaderContext,
  type PreloadedFiles,
} from "./live2dPreloadedFiles.ts";

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

describe("preloadedFilesMiddleware", () => {
  const settings = {};
  const files: PreloadedFiles = new WeakMap([
    [
      settings,
      new Map([
        ["model.physics3.json", encode('{"Version":3}')],
        ["model.moc3", encode("MOC3")],
      ]),
    ],
  ]);
  const load = async (context: Live2DLoaderContext) => {
    let forwarded = false;
    await preloadedFilesMiddleware(files)(context, async () => {
      forwarded = true;
    });
    return { result: context.result, forwarded };
  };

  it("answers a preloaded file by its settings path without the XHR loader", async () => {
    const json = await load({ settings, url: "model.physics3.json", type: "json" });
    expect(json).toEqual({ result: { Version: 3 }, forwarded: false });
    const moc = await load({ settings, url: "model.moc3", type: "arraybuffer" });
    expect(new TextDecoder().decode(moc.result as ArrayBuffer)).toBe("MOC3");
  });

  it("gives every arraybuffer load its own copy", async () => {
    const first = await load({ settings, url: "model.moc3", type: "arraybuffer" });
    const second = await load({ settings, url: "model.moc3", type: "arraybuffer" });
    expect(first.result).not.toBe(second.result);
  });

  it("forwards files it does not hold and loads with no settings", async () => {
    expect((await load({ settings, url: "other.json", type: "json" })).forwarded).toBe(true);
    expect((await load({ settings: {}, url: "model.moc3", type: "json" })).forwarded).toBe(true);
    expect((await load({ url: "model.moc3", type: "json" })).forwarded).toBe(true);
  });
});

describe("redactUrl", () => {
  it("keeps the scheme and path and drops the host, query and fragment", () => {
    expect(redactUrl("http://127.0.0.1:3773/api/bots/lumi/avatar/a.moc3?token=secret#x")).toBe(
      "http:/api/bots/lumi/avatar/a.moc3",
    );
    expect(redactUrl("blob:t3code//app/1b2c")).toBe("blob:t3code//app/1b2c");
    expect(redactUrl("relative/a.json?token=secret")).toBe("relative/a.json");
  });
});

describe("failedUrl", () => {
  it("reads a loader error's url or a texture error's image source", () => {
    expect(failedUrl({ url: "http://h/a.json?t=1" })).toBe("http:/a.json");
    expect(failedUrl({ event: { target: { src: "blob:t3code://app/1" } } })).toBe(
      "blob:t3code://app/1",
    );
    expect(failedUrl(new Error("x"))).toBeUndefined();
    expect(failedUrl("x")).toBeUndefined();
  });
});
