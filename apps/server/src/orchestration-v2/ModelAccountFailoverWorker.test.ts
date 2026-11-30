import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { modelAccountFailoverCommand } from "./ModelAccountFailoverWorker.ts";

const antigravity = ProviderDriverKind.make("antigravity");
const accountA = ProviderInstanceId.make("antigravity");
const accountB = ProviderInstanceId.make("antigravity_work");
const model = "gemini-4-hydrogen";
const nowMs = Date.parse("2026-11-30T12:00:00.000Z");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [accountA]: { driver: antigravity, enabled: true },
    [accountB]: { driver: antigravity, enabled: true },
  },
};
const account = (instanceId: ProviderInstanceId): ServerProvider => ({
  instanceId,
  driver: antigravity,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-30T11:00:00.000Z",
  models: [{ slug: model, name: "Hydrogen", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});
const pool = { providers: [account(accountA), account(accountB)], cooldowns: new Map() };
const shell = {
  id: threadId,
  projectId: ProjectId.make("project-1"),
  providerInstanceId: accountA,
  modelSelection: { instanceId: accountA, model },
  latestRunId: runId,
  archivedAt: null,
  settledOverride: null,
  pendingRuntimeRequest: null,
  status: "failed" as const,
  lastErrorClass: "usage_limit" as const,
  usageLimitResetAt: "2026-11-30T15:00:00.000Z",
  latestRunCompletedAt: DateTime.makeUnsafe(nowMs - 1_000),
};

describe("modelAccountFailoverCommand", () => {
  it("continues a thread whose account hit its limit, so routing moves it", () => {
    expect(modelAccountFailoverCommand({ shell, settings, pool, nowMs })).toMatchObject({
      type: "message.dispatch",
      threadId,
      manualContinuationOfRunId: runId,
      modelSelection: { instanceId: accountA, model },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  it("fails over a model pinned to a removed or disabled account", () => {
    for (const target of [ProviderInstanceId.make("antigravity_gone"), accountB]) {
      const stale = {
        ...settings,
        providerInstances: {
          ...settings.providerInstances,
          [accountB]: { driver: antigravity, enabled: false },
          [ProviderInstanceId.make("antigravity_spare")]: { driver: antigravity, enabled: true },
        },
        modelAccounts: { [antigravity]: { [model]: target } },
      };
      const spare = account(ProviderInstanceId.make("antigravity_spare"));
      expect(
        modelAccountFailoverCommand({
          shell,
          settings: stale,
          pool: { providers: [account(accountA), spare], cooldowns: new Map() },
          nowMs,
        }),
      ).toMatchObject({ type: "message.dispatch", threadId });
    }
  });

  it("leaves pinned models, other failures, and lone accounts to the normal limit flow", () => {
    const pinned = { ...settings, modelAccounts: { [antigravity]: { [model]: accountA } } };
    expect(modelAccountFailoverCommand({ shell, settings: pinned, pool, nowMs })).toBeNull();
    expect(
      modelAccountFailoverCommand({
        shell: { ...shell, lastErrorClass: "provider_error" },
        settings,
        pool,
        nowMs,
      }),
    ).toBeNull();
    expect(
      modelAccountFailoverCommand({
        shell,
        settings,
        pool: { providers: [account(accountA)], cooldowns: new Map() },
        nowMs,
      }),
    ).toBeNull();
    expect(
      modelAccountFailoverCommand({
        shell,
        settings,
        pool: { ...pool, cooldowns: new Map([[accountB, nowMs + 60_000]]) },
        nowMs,
      }),
    ).toBeNull();
    expect(
      modelAccountFailoverCommand({
        shell: { ...shell, settledOverride: "settled" },
        settings,
        pool,
        nowMs,
      }),
    ).toBeNull();
  });
});
