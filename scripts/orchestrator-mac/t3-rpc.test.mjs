import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  launchBlocker,
  launchModelCandidates,
  launchWithFallback,
  orderLaunchCandidates,
  resolveLaunchModelSelection,
} from "./t3-rpc.mjs";

NodeTest.test("post-install launch defaults to the requested Codex instance and Luna model", () => {
  NodeAssert.deepEqual(resolveLaunchModelSelection({}), {
    instanceId: "codex",
    model: "gpt-6-luna",
  });
});

NodeTest.test("launch model selection honors explicit provider and model flags", () => {
  NodeAssert.deepEqual(
    resolveLaunchModelSelection({ "provider-instance": "codex", model: "gpt-6-luna" }),
    { instanceId: "codex", model: "gpt-6-luna" },
  );
});

const readyProvider = (instanceId, overrides = {}) => ({
  instanceId,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  ...overrides,
});
const devin = { instanceId: "acpRegistry_devin", model: "swe-2-1-medium" };
const opus = { instanceId: "claudeAgent", model: "claude-opus-5-5" };

NodeTest.test("the launch falls back to Claude Opus 5.5 unless told otherwise", () => {
  NodeAssert.deepEqual(
    launchModelCandidates({ "provider-instance": devin.instanceId, model: devin.model }),
    [devin, opus],
  );
  NodeAssert.deepEqual(
    launchModelCandidates({ "provider-instance": opus.instanceId, model: opus.model }),
    [opus],
  );
});

NodeTest.test("a provider disabled for the project is skipped and logged", () => {
  const lines = [];
  const config = {
    providers: [readyProvider(devin.instanceId), readyProvider(opus.instanceId)],
    settings: {
      projectSettingsOverrides: {
        brain: { providerInstances: { [devin.instanceId]: { enabled: false } } },
      },
    },
  };
  NodeAssert.deepEqual(
    orderLaunchCandidates([devin, opus], config, "brain", (line) => lines.push(line)),
    [opus],
  );
  NodeAssert.match(lines[0], /acpRegistry_devin.*disabled for this project/);
  // Another project keeps the preferred instance.
  NodeAssert.deepEqual(
    orderLaunchCandidates([devin, opus], config, "other", () => {}),
    [devin, opus],
  );
});

NodeTest.test("launch blockers cover a disabled, missing, or signed-out instance", () => {
  const config = (provider) => ({ providers: [provider], settings: {} });
  NodeAssert.equal(launchBlocker(config(readyProvider("a")), "p", "a"), null);
  NodeAssert.match(
    launchBlocker(config(readyProvider("a", { enabled: false })), "p", "a"),
    /disabled/,
  );
  NodeAssert.match(launchBlocker(config(readyProvider("a")), "p", "b"), /not configured/);
  NodeAssert.match(
    launchBlocker(config(readyProvider("a", { auth: { status: "unauthenticated" } })), "p", "a"),
    /not signed in/,
  );
});

NodeTest.test("a provider refusal from the server moves on to the fallback", async () => {
  const lines = [];
  const tried = [];
  const { selection, result } = await launchWithFallback(
    [devin, opus],
    async (candidate) => {
      tried.push(candidate.instanceId);
      if (candidate.instanceId === devin.instanceId) {
        throw new Error(
          'orchestration.launchThread failed: Provider instance "acpRegistry_devin" is disabled for project brain.',
        );
      }
      return { threadId: "t1" };
    },
    (line) => lines.push(line),
  );
  NodeAssert.deepEqual(tried, [devin.instanceId, opus.instanceId]);
  NodeAssert.deepEqual(selection, opus);
  NodeAssert.deepEqual(result, { threadId: "t1" });
  NodeAssert.match(lines.at(-1), /uses claudeAgent\/claude-opus-5-5/);
});

NodeTest.test("other launch failures are not retried on another provider", async () => {
  await NodeAssert.rejects(
    launchWithFallback(
      [devin, opus],
      async () => {
        throw new Error("orchestration.launchThread: timed out");
      },
      () => {},
    ),
    /timed out/,
  );
});
