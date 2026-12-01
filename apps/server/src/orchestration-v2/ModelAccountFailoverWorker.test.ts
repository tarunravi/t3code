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

  it("leaves a thread on its account while the driver's pooling is off", () => {
    const unpooled = { ...settings, accountPools: { [antigravity]: false } };
    expect(modelAccountFailoverCommand({ shell, settings: unpooled, pool, nowMs })).toBeNull();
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

  it("skips another instance of the same login, which shares the spent allowance", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const ids = ["cursor", "cursor_dup", "cursor_other"].map((id) => ProviderInstanceId.make(id));
    const login = (instanceId: ProviderInstanceId, email: string): ServerProvider => ({
      ...account(instanceId),
      driver: cursor,
      auth: { status: "authenticated", email },
      models: [{ slug: "composer-2", name: "Composer", isCustom: false, capabilities: null }],
    });
    const cursorSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: Object.fromEntries(
        ids.map((id) => [id, { driver: cursor, enabled: true }]),
      ),
    };
    const cursorShell = {
      ...shell,
      providerInstanceId: ids[0]!,
      modelSelection: { instanceId: ids[0]!, model: "composer-2" },
    };
    const duplicate = [login(ids[0]!, "me@example.com"), login(ids[1]!, "ME@example.com")];
    expect(
      modelAccountFailoverCommand({
        shell: cursorShell,
        settings: cursorSettings,
        pool: { providers: duplicate, cooldowns: new Map() },
        nowMs,
      }),
    ).toBeNull();
    expect(
      modelAccountFailoverCommand({
        shell: cursorShell,
        settings: cursorSettings,
        pool: {
          providers: [...duplicate, login(ids[2]!, "other@example.com")],
          cooldowns: new Map(),
        },
        nowMs,
      }),
    ).toMatchObject({ type: "message.dispatch", threadId });
  });

  it("never fails a Codex thread over to another account, even when pooled", () => {
    const codex = ProviderDriverKind.make("codex");
    const ids = [ProviderInstanceId.make("codex"), ProviderInstanceId.make("codex_work")];
    const codexSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      accountPools: { [codex]: true },
      providerInstances: Object.fromEntries(
        ids.map((id) => [id, { driver: codex, enabled: true }]),
      ),
    };
    const native = (instanceId: ProviderInstanceId, email: string): ServerProvider => ({
      ...account(instanceId),
      driver: codex,
      auth: { status: "authenticated", type: "chatgpt", email, workspaceId: `ws-${email}` },
      models: [{ slug: "gpt-6.2", name: "GPT", isCustom: false, capabilities: null }],
    });
    expect(
      modelAccountFailoverCommand({
        shell: {
          ...shell,
          providerInstanceId: ids[0]!,
          modelSelection: { instanceId: ids[0]!, model: "gpt-6.2" },
        },
        settings: codexSettings,
        pool: {
          providers: [native(ids[0]!, "a@example.com"), native(ids[1]!, "b@example.com")],
          cooldowns: new Map(),
        },
        nowMs,
      }),
    ).toBeNull();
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
