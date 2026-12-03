# Fork TestFlight lane

`.github/workflows/mobile-testflight-fork.yml` is a manual, fork-owned iOS TestFlight lane for the personal App Store Connect app **T3Code Bots** (`com.tarun.t3code`, ASC app id `6841307003`). It uses Expo prebuild plus local `xcodebuild`; it does not authenticate to EAS, use `EXPO_TOKEN`, or run on Blacksmith/upstream runners.

## One-time Apple signing setup

The public App Store Connect API cannot attach an App Group to an App ID. Do this once in the Apple Developer portal before the first dispatch; the lane's preflight fails until every step is visible in an active App Store profile.

1. Register the App Group `group.com.tarun.t3code`.
2. Register or confirm these explicit App IDs:
   - `com.tarun.t3code`
   - `com.tarun.t3code.widgets`
   - `com.tarun.t3code.sharing`
3. On each App ID, enable **App Groups**, open the capability's Configure/Edit panel, select `group.com.tarun.t3code`, and save. Selecting the capability checkbox alone is not enough.
4. On `com.tarun.t3code`, enable **Push Notifications**, **Associated Domains**, and **Sign in with Apple**.
5. Create or regenerate an active iOS **App Store** provisioning profile for each of the three App IDs after saving the App Group association. A profile created before the association can carry stale entitlements; regenerate or replace it.

The Admin API key can create certificates and update provisioning profiles, but it cannot perform the App Group association in step 3. The preflight uses only documented read endpoints: bundle IDs, capabilities, and profile contents.

Xcode cloud-managed signing mints a new development certificate on the ephemeral runner and orphans it when the runner dies; Apple caps certificates per type, so enough runs break the archive step. The lane snapshots existing development certificates before the archive and deletes run-scoped additions afterward (`asc-dev-cert-guard.mjs`), warning rather than failing if deletion does not complete. Certificates other machines created before the snapshot are never touched; if a hard-killed run still leaks one, delete it in the Apple portal.

## Repository secrets and variables

Add these repository secrets in `tarunravi/t3code`:

- `ASC_KEY_ID` — App Store Connect API key id.
- `ASC_ISSUER_ID` — App Store Connect API issuer id.
- `ASC_API_KEY_P8` — the complete `.p8` PEM contents, including the BEGIN/END lines. Use an **Admin** key because Xcode cloud-managed signing may need to create or update signing assets it is allowed to manage.

Optional public repository variables can enable T3 Connect or Clerk sign-in in the built app: `T3CODE_CLERK_PUBLISHABLE_KEY`, `T3CODE_CLERK_JWT_TEMPLATE`, `T3CODE_RELAY_URL`, `EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_CLERK_GOOGLE_ANDROID_CLIENT_ID`, and `EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME`. These values are compiled into client apps and are not secrets. Leave them empty for a direct-connect build with cloud sign-in disabled.

## TestFlight distribution

Uploading an IPA does not by itself make it installable. Create one internal TestFlight group for the app with access to all builds, then add the App Store Connect users who should test it. Internal builds do not require Beta App Review. The first fork setup uses group `Internal` with automatic access to all builds and `app@tarunravi.com` as the initial tester.

## Running

Dispatch **Fork iOS TestFlight** manually. Blank `build_number` queries App Store Connect and uses the highest existing numeric build plus one. `upload=false` signs and verifies the IPA but keeps it as a workflow artifact instead of uploading it.

The lane forces the production iOS bundle identifier, display name, team id, version, and build number for the fork app. Expo OTA updates are disabled because no fork-owned EAS project exists.

The private key is written only under the runner's temporary directory for the early API preflight, removed before dependency install, Expo prebuild, and CocoaPods, then restored solely for archive, export, and upload. `altool` receives it by explicit path rather than a copy in a searched key directory. Archive and export use Xcode cloud-managed automatic signing with the App Store Connect key; the archive must be signed so entitlements and embedded provisioning profiles survive into the export.

Final verification unpacks the IPA and fails unless the main app and both app extensions:

- have an Apple/iPhone Distribution signature for team `6H5JQWHG3S` with `get-task-allow` false;
- embed an unexpired provisioning profile for the same team and bundle id;
- include `group.com.tarun.t3code` in both signed and profile app-group entitlements;
- keep every signed entitlement within what the embedded profile allows, including Apple wildcard entries.

The main app must also keep its keychain access group, Sign in with Apple, the three associated domains, and `aps-environment=production` in both the signature and embedded profile.
