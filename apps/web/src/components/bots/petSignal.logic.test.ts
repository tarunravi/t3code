import { describe, expect, it } from "vite-plus/test";

import {
  petEventFor,
  petSidebarStatus,
  petStateFor,
  pickPetBot,
  summarizePetBot,
  type PetBotSummary,
  type PetThreadObservation,
} from "./petSignal.logic.ts";

const thread = (overrides: Partial<PetThreadObservation>): PetThreadObservation => ({
  environmentId: "env",
  threadId: "t1",
  state: "idle",
  runId: "run-1",
  settled: true,
  attention: null,
  updatedAtMs: 1,
  ...overrides,
});

describe("petStateFor", () => {
  it("maps sidebar statuses onto the four Codex states plus idle", () => {
    const base = { live: false, unseenCompletion: false };
    expect(petStateFor({ ...base, status: "approval" })).toBe("needs-input");
    expect(petStateFor({ ...base, status: "input" })).toBe("needs-input");
    expect(petStateFor({ ...base, status: "failed" })).toBe("blocked");
    expect(petStateFor({ ...base, status: "limited" })).toBe("blocked");
    expect(petStateFor({ ...base, status: "working" })).toBe("working");
    expect(petStateFor({ ...base, status: "waiting", live: true })).toBe("working");
    expect(petStateFor({ ...base, status: "ready", unseenCompletion: true })).toBe("ready");
    expect(petStateFor({ ...base, status: "ready" })).toBe("idle");
    expect(petStateFor({ ...base, status: "offline" })).toBe("idle");
  });
});

describe("petSidebarStatus", () => {
  it("counts a failed run as a failure until the thread is opened after it", () => {
    const base = { runFailed: false, threadFailed: false, failureSeen: false };
    expect(petSidebarStatus({ ...base, status: "ready" })).toBe("ready");
    expect(petSidebarStatus({ ...base, status: "ready", runFailed: true })).toBe("failed");
    expect(petSidebarStatus({ ...base, status: "ready", threadFailed: true })).toBe("failed");
    expect(petSidebarStatus({ ...base, status: "waiting", threadFailed: true })).toBe("failed");
    expect(petSidebarStatus({ ...base, status: "ready", runFailed: true, failureSeen: true })).toBe(
      "ready",
    );
    expect(petSidebarStatus({ ...base, status: "working", runFailed: true })).toBe("working");
    expect(
      petSidebarStatus({ ...base, status: "waiting", threadFailed: true, failureSeen: true }),
    ).toBe("ready");
  });
});

describe("petEventFor", () => {
  it("celebrates once when a running turn settles", () => {
    const running = thread({ state: "working", runId: "run-2", settled: false });
    const done = thread({ state: "ready", runId: "run-2", settled: true });
    expect(petEventFor(running, done)).toEqual({ kind: "done", id: "done:t1:run-2" });
    // Seeing the same finished turn again is not a new event.
    expect(petEventFor(done, done)).toBeNull();
  });

  it("announces nothing on the first sighting, so a reconnect replay never celebrates", () => {
    expect(petEventFor(undefined, thread({ state: "ready", runId: "run-9" }))).toBeNull();
    expect(
      petEventFor(undefined, thread({ state: "blocked", attention: "failed:run-9" })),
    ).toBeNull();
  });

  it("announces a new failure and a new question once each", () => {
    const working = thread({ state: "working", settled: false });
    const failed = thread({ state: "blocked", attention: "failed:run-1", settled: false });
    expect(petEventFor(working, failed)?.kind).toBe("failed");
    expect(petEventFor(failed, failed)).toBeNull();
    const asking = thread({ state: "needs-input", attention: "approval:req-1", settled: false });
    expect(petEventFor(working, asking)).toEqual({
      kind: "needs-input",
      id: "input:t1:approval:req-1",
    });
    expect(petEventFor(asking, asking)).toBeNull();
    const askingAgain = thread({
      state: "needs-input",
      attention: "approval:req-2",
      settled: false,
    });
    expect(petEventFor(asking, askingAgain)?.kind).toBe("needs-input");
  });
});

describe("summarizePetBot and pickPetBot", () => {
  it("takes a bot's most urgent thread, its own thread on a tie", () => {
    const summary = summarizePetBot({
      botId: "lumi",
      main: true,
      ownThreadId: "own",
      threads: [
        thread({ threadId: "own", state: "working", updatedAtMs: 1 }),
        thread({ threadId: "managed", state: "needs-input", updatedAtMs: 2 }),
        thread({ threadId: "other", state: "working", updatedAtMs: 9 }),
      ],
    });
    expect(summary.state).toBe("needs-input");
    expect(summary.thread?.threadId).toBe("managed");
    const tie = summarizePetBot({
      botId: "lumi",
      main: true,
      ownThreadId: "own",
      threads: [
        thread({ threadId: "other", state: "working", updatedAtMs: 9 }),
        thread({ threadId: "own", state: "working", updatedAtMs: 1 }),
      ],
    });
    expect(tie.thread?.threadId).toBe("own");
  });

  it("an idle bot opens its own thread", () => {
    const summary = summarizePetBot({
      botId: "kai",
      main: false,
      ownThreadId: "own",
      threads: [thread({ threadId: "managed", updatedAtMs: 5 }), thread({ threadId: "own" })],
    });
    expect(summary).toMatchObject({ state: "idle", thread: { threadId: "own" } });
  });

  it("shows the most urgent bot: needs input > blocked > ready > working, then the main bot", () => {
    const bot = (botId: string, state: PetBotSummary["state"], main = false): PetBotSummary => ({
      botId,
      main,
      state,
      thread: { environmentId: "env", threadId: botId },
      updatedAtMs: 1,
    });
    expect(pickPetBot([bot("a", "working"), bot("b", "ready")])?.winner.botId).toBe("b");
    expect(pickPetBot([bot("a", "ready"), bot("b", "blocked")])?.winner.botId).toBe("b");
    expect(pickPetBot([bot("a", "needs-input"), bot("b", "blocked")])?.winner.botId).toBe("a");
    expect(pickPetBot([bot("a", "working"), bot("b", "working", true)])?.winner.botId).toBe("b");
    expect(pickPetBot([bot("a", "working"), bot("b", "idle"), bot("c", "ready")])).toMatchObject({
      winner: { botId: "c" },
      others: 1,
    });
    expect(pickPetBot([])).toBeNull();
  });
});
