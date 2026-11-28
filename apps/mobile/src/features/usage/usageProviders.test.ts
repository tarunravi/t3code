import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));

import { providerColors } from "./providerColors";
import { PROVIDER_LABEL, PROVIDER_ORDER, usageProviderKind } from "./usageProviders";

describe("mobile usageProviders", () => {
  it("labels Devin usage while leaving generic ACP Registry unclassified", () => {
    expect(PROVIDER_ORDER).toContain("devin");
    expect(PROVIDER_LABEL.devin).toBe("Devin");
    expect(usageProviderKind("acpRegistry")).toBeNull();
    expect(usageProviderKind("devin")).toBe("devin");
    expect(providerColors("light").devin).toBeTruthy();
    expect(providerColors("dark").devin).toBeTruthy();
  });
});
