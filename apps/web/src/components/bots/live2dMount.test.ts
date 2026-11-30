import { describe, expect, it, vi } from "vite-plus/test";

import { startRigMotion } from "./live2dMount.ts";

describe("startRigMotion", () => {
  it("plays a named group at force priority over the idle loop", async () => {
    const motion = vi.fn(async () => true);
    expect(await startRigMotion({ motion }, ["Idle", "Wave"], "Wave")).toBe(true);
    expect(motion).toHaveBeenCalledWith("Wave", 0, 3);
  });

  it("refuses a group the rig lacks and swallows rig errors", async () => {
    const motion = vi.fn(async () => {
      throw new Error("bad motion file");
    });
    expect(await startRigMotion({ motion }, ["Idle"], "Wave")).toBe(false);
    expect(motion).not.toHaveBeenCalled();
    expect(await startRigMotion({ motion }, ["Wave"], "Wave")).toBe(false);
  });
});
