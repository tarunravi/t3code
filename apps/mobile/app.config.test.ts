import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () =>
    Object.fromEntries(
      [
        "APP_VARIANT",
        "T3CODE_IOS_APP_NAME",
        "T3CODE_IOS_APPLE_TEAM_ID",
        "T3CODE_IOS_BUILD_NUMBER",
        "T3CODE_IOS_BUNDLE_IDENTIFIER",
      ].flatMap((name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("applies explicit iOS fork overrides without changing the Android identifier", async () => {
  vi.stubEnv("APP_VARIANT", "production");
  vi.stubEnv("T3CODE_IOS_APP_NAME", "T3Code Bots");
  vi.stubEnv("T3CODE_IOS_APPLE_TEAM_ID", "6H5JQWHG3S");
  vi.stubEnv("T3CODE_IOS_BUILD_NUMBER", "42");
  vi.stubEnv("T3CODE_IOS_BUNDLE_IDENTIFIER", "com.tarun.t3code");

  const config = await loadConfig("production");
  expect(config.name).toBe("T3Code Bots");
  expect(config.ios?.bundleIdentifier).toBe("com.tarun.t3code");
  expect(config.ios?.buildNumber).toBe("42");
  expect(config.ios?.appleTeamId).toBe("6H5JQWHG3S");
  expect(config.ios?.entitlements?.["aps-environment"]).toBe("production");
  expect(config.android?.package).toBe("com.t3tools.t3code");
});
