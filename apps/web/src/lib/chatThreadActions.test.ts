import { ProviderDriverKind, ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { composerPicksAccount, resolveNewThreadModelSelectionOverride } from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};

describe("chatThreadActions", () => {
  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });
});

describe("composerPicksAccount", () => {
  const codex = ProviderInstanceId.make("codex");
  const codexWork = ProviderInstanceId.make("codex_work");
  const claude = ProviderInstanceId.make("claudeAgent");
  const drivers = new Map([
    [codex, ProviderDriverKind.make("codex")],
    [codexWork, ProviderDriverKind.make("codex")],
    [claude, ProviderDriverKind.make("claudeAgent")],
  ]);
  const picks = (input: {
    readonly picked: ProviderInstanceId;
    readonly explicit?: boolean;
    readonly serverThread?: boolean;
  }) =>
    composerPicksAccount({
      serverThread: input.serverThread ?? true,
      draft: input.explicit === false ? {} : { modelSelectionExplicit: true },
      picked: input.picked,
      threadSelection: { instanceId: codex, model: "gpt-6.2" },
      driverOf: (instanceId) => drivers.get(instanceId),
    });

  it("marks only a user's pick of another account of the thread's driver", () => {
    expect(picks({ picked: codexWork })).toBe(true);
    expect(picks({ picked: codex })).toBe(false);
    expect(picks({ picked: claude })).toBe(false);
  });

  it("leaves seeded selections and new threads to pooling", () => {
    expect(picks({ picked: codexWork, explicit: false })).toBe(false);
    expect(picks({ picked: codexWork, serverThread: false })).toBe(false);
  });
});
