#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

cd "$(dirname "$0")/.."

export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

MODE="${1:-}"
APP_VERSION="${T3CODE_MOBILE_VERSION:-}"
BUILD_NUMBER="${T3CODE_IOS_BUILD_NUMBER:-}"
TEAM_ID="${T3CODE_IOS_APPLE_TEAM_ID:-}"
BUNDLE_ID="${T3CODE_IOS_BUNDLE_IDENTIFIER:-}"
DISPLAY_NAME="${T3CODE_IOS_APP_NAME:-}"
BUILD_DIR="${T3_TESTFLIGHT_BUILD_DIR:-$PWD/build/testflight}"
ARCHIVE_PATH="$BUILD_DIR/T3CodeBots.xcarchive"
EXPORT_PATH="$BUILD_DIR/export"

usage() {
  echo "Usage: testflight-cloud-build.sh <prebuild|archive|export-ipa|verify|upload>" >&2
  exit 2
}

die() {
  echo "error: $*" >&2
  exit 1
}

validate_common() {
  [ -n "$APP_VERSION" ] || die "T3CODE_MOBILE_VERSION is required"
  [ -n "$BUILD_NUMBER" ] || die "T3CODE_IOS_BUILD_NUMBER is required"
  [ -n "$TEAM_ID" ] || die "T3CODE_IOS_APPLE_TEAM_ID is required"
  [ -n "$BUNDLE_ID" ] || die "T3CODE_IOS_BUNDLE_IDENTIFIER is required"
  [ -n "$DISPLAY_NAME" ] || die "T3CODE_IOS_APP_NAME is required"
  [[ "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "T3CODE_MOBILE_VERSION must be three numeric components, such as 3.0.0"
  [[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || die "T3CODE_IOS_BUILD_NUMBER must contain only digits"
  [[ "$TEAM_ID" =~ ^[A-Z0-9]{10}$ ]] || die "T3CODE_IOS_APPLE_TEAM_ID must be a 10-character Apple Team ID"
}

validate_asc() {
  [ -n "${ASC_KEY_ID:-}" ] || die "ASC_KEY_ID is required"
  [ -n "${ASC_ISSUER_ID:-}" ] || die "ASC_ISSUER_ID is required"
}

validate_asc_key_file() {
  validate_asc
  [ -n "${ASC_KEY_PATH:-}" ] || die "ASC_KEY_PATH is required"
  [ -s "$ASC_KEY_PATH" ] || die "ASC_KEY_PATH does not exist or is empty"
}

workspace_path() {
  local workspaces=(ios/*.xcworkspace)
  [ "${#workspaces[@]}" -eq 1 ] || die "expected exactly one iOS workspace, found ${#workspaces[@]}"
  printf '%s\n' "${workspaces[0]}"
}

scheme_name() {
  local schemes=(ios/*.xcodeproj/xcshareddata/xcschemes/*.xcscheme)
  [ "${#schemes[@]}" -eq 1 ] || die "expected exactly one shared iOS scheme, found ${#schemes[@]}"
  basename "${schemes[0]}" .xcscheme
}

ipa_path() {
  local ipas=("$EXPORT_PATH"/*.ipa)
  [ "${#ipas[@]}" -eq 1 ] || die "expected exactly one exported IPA in $EXPORT_PATH, found ${#ipas[@]}"
  printf '%s\n' "${ipas[0]}"
}

plist_value() {
  /usr/libexec/PlistBuddy -c "Print :$1" "$2" 2>/dev/null
}

prebuild() {
  validate_common
  echo "Generating the iOS project with Expo prebuild (no EAS credentials)."
  CI=1 EXPO_NO_GIT_STATUS=1 APP_VARIANT=production \
    pnpm exec expo prebuild --clean --platform ios --no-install

  local scheme
  scheme="$(scheme_name)"

  echo "Installing CocoaPods; this creates the workspace used by the archive step."
  if ! (cd ios && pod install); then
    echo "pod install failed; retrying once with --repo-update." >&2
    (cd ios && pod install --repo-update)
  fi

  local workspace
  workspace="$(workspace_path)"
  echo "Generated workspace $workspace with scheme $scheme."
}

archive() {
  validate_common
  validate_asc_key_file
  local workspace
  local scheme
  local log
  workspace="$(workspace_path)"
  scheme="$(scheme_name)"
  mkdir -p "$BUILD_DIR"
  log="$BUILD_DIR/archive.log"

  echo "Archiving $scheme with Xcode cloud-managed Apple Distribution signing."
  xcodebuild \
    -workspace "$workspace" \
    -scheme "$scheme" \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE_PATH" \
    -allowProvisioningUpdates \
    -authenticationKeyPath "$ASC_KEY_PATH" \
    -authenticationKeyID "$ASC_KEY_ID" \
    -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
    archive \
    DEVELOPMENT_TEAM="$TEAM_ID" \
    CODE_SIGN_STYLE=Automatic \
    MARKETING_VERSION="$APP_VERSION" \
    CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
    CLANG_ENABLE_CODE_COVERAGE=NO \
    2>&1 | tee "$log"
}

export_failure_is_transient() {
  /usr/bin/grep -Eqi 'network connection was lost|network error|timed out|temporarily unavailable|NSURLErrorDomain' "$1"
}

export_ipa() {
  validate_common
  validate_asc_key_file
  local log
  local attempt
  local max_attempts=3
  mkdir -p "$BUILD_DIR"

  cat > "$BUILD_DIR/ExportOptions.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>export</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
  <key>uploadSymbols</key>
  <true/>
  <key>testFlightInternalTestingOnly</key>
  <true/>
</dict>
</plist>
EOF

  for attempt in $(seq 1 "$max_attempts"); do
    rm -rf "$EXPORT_PATH"
    mkdir -p "$EXPORT_PATH"
    log="$BUILD_DIR/export-attempt-$attempt.log"

    echo "Exporting the archive with Xcode cloud-managed distribution signing (attempt $attempt of $max_attempts)."
    if xcodebuild -exportArchive \
      -archivePath "$ARCHIVE_PATH" \
      -exportPath "$EXPORT_PATH" \
      -exportOptionsPlist "$BUILD_DIR/ExportOptions.plist" \
      -allowProvisioningUpdates \
      -authenticationKeyPath "$ASC_KEY_PATH" \
      -authenticationKeyID "$ASC_KEY_ID" \
      -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
      2>&1 | tee "$log"; then
      ipa_path >/dev/null
      return 0
    fi

    if [ "$attempt" -lt "$max_attempts" ] && export_failure_is_transient "$log"; then
      echo "Export failed with a transient network error; retrying in 30 seconds." >&2
      sleep 30
    else
      return 1
    fi
  done
}

verify_ipa() {
  validate_common
  local ipa
  local unpack
  local app
  ipa="$(ipa_path)"
  unpack="$BUILD_DIR/verify-ipa"
  rm -rf "$unpack"
  mkdir -p "$unpack"
  unzip -q "$ipa" -d "$unpack"

  local apps=("$unpack"/Payload/*.app)
  [ "${#apps[@]}" -eq 1 ] || die "expected exactly one app in the IPA payload, found ${#apps[@]}"
  app="${apps[0]}"
  local plist="$app/Info.plist"
  [ -f "$plist" ] || die "IPA payload app has no Info.plist"

  local actual_bundle
  local actual_display
  local actual_version
  local actual_build
  actual_bundle="$(plist_value CFBundleIdentifier "$plist")"
  actual_display="$(plist_value CFBundleDisplayName "$plist")"
  actual_version="$(plist_value CFBundleShortVersionString "$plist")"
  actual_build="$(plist_value CFBundleVersion "$plist")"

  [ "$actual_bundle" = "$BUNDLE_ID" ] || die "IPA bundle id is $actual_bundle, expected $BUNDLE_ID"
  [ "$actual_display" = "$DISPLAY_NAME" ] || die "IPA display name is $actual_display, expected $DISPLAY_NAME"
  [ "$actual_version" = "$APP_VERSION" ] || die "IPA version is $actual_version, expected $APP_VERSION"
  [ "$actual_build" = "$BUILD_NUMBER" ] || die "IPA build is $actual_build, expected $BUILD_NUMBER"

  for plugin in "$app"/PlugIns/*.appex; do
    local plugin_build
    local plugin_version
    plugin_build="$(plist_value CFBundleVersion "$plugin/Info.plist")"
    plugin_version="$(plist_value CFBundleShortVersionString "$plugin/Info.plist")"
    [ "$plugin_build" = "$BUILD_NUMBER" ] || die "$(basename "$plugin") build is $plugin_build, expected $BUILD_NUMBER"
    [ "$plugin_version" = "$APP_VERSION" ] || die "$(basename "$plugin") version is $plugin_version, expected $APP_VERSION"
  done

  codesign --verify --deep --strict "$app"

  APP_PATH="$app" EXPECTED_BUNDLE_ID="$BUNDLE_ID" EXPECTED_TEAM_ID="$TEAM_ID" python3 - <<'PY'
import os
import plistlib
import re
import subprocess
from datetime import datetime
from pathlib import Path

app = Path(os.environ["APP_PATH"])
expected_bundle_id = os.environ["EXPECTED_BUNDLE_ID"]
expected_team_id = os.environ["EXPECTED_TEAM_ID"]
expected_app_group = f"group.{expected_bundle_id}"
expected_extensions = {
    f"{expected_bundle_id}.sharing",
    f"{expected_bundle_id}.widgets",
}
required_domains = {
    "applinks:app.t3.codes",
    "applinks:clerk.t3.codes",
    "webcredentials:clerk.t3.codes",
}


def fail(message):
    raise SystemExit(f"error: {message}")


def run(args):
    return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)


def parse_xml_plist(data, description):
    start = data.find(b"<?xml")
    if start < 0:
        fail(f"{description} did not contain an XML plist")
    try:
        return plistlib.loads(data[start:])
    except Exception as error:
        fail(f"{description} could not be parsed: {error}")


def signed_entitlements(bundle):
    result = run(["codesign", "-d", "--entitlements", ":-", str(bundle)])
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", "replace").strip()
        fail(f"could not read signed entitlements for {bundle.name}: {detail}")
    return parse_xml_plist(result.stdout, f"signed entitlements for {bundle.name}")


def embedded_profile(bundle):
    profile_path = bundle / "embedded.mobileprovision"
    if not profile_path.is_file():
        fail(f"{bundle.name} has no embedded.mobileprovision")
    result = run(["security", "cms", "-D", "-i", str(profile_path)])
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", "replace").strip()
        fail(f"could not decode embedded profile for {bundle.name}: {detail}")
    return parse_xml_plist(result.stdout, f"embedded profile for {bundle.name}")


def codesign_details(bundle):
    result = run(["codesign", "-dvvv", str(bundle)])
    output = (result.stdout + result.stderr).decode("utf-8", "replace")
    if result.returncode != 0:
        fail(f"could not inspect the code signature for {bundle.name}: {output.strip()}")
    details = {}
    for line in output.splitlines():
        key, separator, value = line.partition("=")
        if separator:
            details.setdefault(key, []).append(value)
    return details


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def wildcard_match(pattern, value):
    if not isinstance(pattern, str) or not isinstance(value, str):
        return pattern == value
    regex = re.escape(pattern).replace(r"\*", ".*")
    return re.fullmatch(regex, value) is not None


def profile_allows(profile_value, signed_value):
    if isinstance(signed_value, list):
        return all(profile_allows(profile_value, item) for item in signed_value)
    for candidate in as_list(profile_value):
        if isinstance(candidate, str) and isinstance(signed_value, str):
            if wildcard_match(candidate, signed_value):
                return True
        elif type(candidate) is type(signed_value) and candidate == signed_value:
            return True
    return False


def info_plist(bundle):
    path = bundle / "Info.plist"
    if not path.is_file():
        fail(f"{bundle.name} has no Info.plist")
    return plistlib.loads(path.read_bytes())


def check_bundle(bundle, is_main):
    info = info_plist(bundle)
    target_bundle_id = info.get("CFBundleIdentifier")
    if not isinstance(target_bundle_id, str):
        fail(f"{bundle.name} has no CFBundleIdentifier")

    signed = signed_entitlements(bundle)
    profile = embedded_profile(bundle)
    profile_entitlements = profile.get("Entitlements")
    if not isinstance(profile_entitlements, dict) or not profile_entitlements:
        fail(f"{bundle.name}'s embedded profile has no entitlements")
    details = codesign_details(bundle)

    problems = []
    label = f"{bundle.name} ({target_bundle_id})"

    authorities = details.get("Authority", [])
    if not any(
        authority == "Apple Distribution"
        or authority.startswith("Apple Distribution:")
        or authority.startswith("iPhone Distribution:")
        for authority in authorities
    ):
        problems.append("leaf signature is not Apple/iPhone Distribution")
    if details.get("TeamIdentifier") != [expected_team_id]:
        problems.append(f"code signature team is {details.get('TeamIdentifier')}, expected {expected_team_id}")

    team_identifiers = as_list(profile.get("TeamIdentifier"))
    if expected_team_id not in team_identifiers:
        problems.append(f"embedded profile team identifiers are {team_identifiers}, expected {expected_team_id}")

    expiration = profile.get("ExpirationDate")
    if isinstance(expiration, datetime) and expiration <= datetime.utcnow():
        problems.append(f"embedded profile expired at {expiration}")

    if signed.get("get-task-allow") is not False:
        problems.append(f"signed get-task-allow is {signed.get('get-task-allow')}, expected false")
    if profile_entitlements.get("get-task-allow") is not False:
        problems.append(
            f"profile get-task-allow is {profile_entitlements.get('get-task-allow')}, expected false"
        )

    signed_app_identifier = signed.get("application-identifier")
    expected_suffix = f".{target_bundle_id}"
    if not isinstance(signed_app_identifier, str) or not signed_app_identifier.endswith(expected_suffix):
        problems.append(
            f"signed application-identifier is {signed_app_identifier}, expected a prefix plus {expected_suffix}"
        )

    for key, signed_value in sorted(signed.items()):
        if key not in profile_entitlements:
            problems.append(f"signed entitlement {key} is absent from the embedded profile")
        elif not profile_allows(profile_entitlements[key], signed_value):
            problems.append(
                f"signed entitlement {key} value {signed_value!r} is not allowed by profile value {profile_entitlements[key]!r}"
            )

    signed_groups = as_list(signed.get("com.apple.security.application-groups"))
    profile_groups = as_list(profile_entitlements.get("com.apple.security.application-groups"))
    if expected_app_group not in signed_groups:
        problems.append(f"signed app groups {signed_groups} do not include {expected_app_group}")
    if expected_app_group not in profile_groups:
        problems.append(f"profile app groups {profile_groups} do not include {expected_app_group}")

    if is_main:
        expected_keychain_group = signed_app_identifier
        signed_keychain_groups = as_list(signed.get("keychain-access-groups"))
        if expected_keychain_group not in signed_keychain_groups:
            problems.append(
                f"signed keychain access groups {signed_keychain_groups} do not include {expected_keychain_group}"
            )
        if "keychain-access-groups" not in profile_entitlements:
            problems.append("embedded profile has no keychain-access-groups entitlement")

        if "Default" not in as_list(signed.get("com.apple.developer.applesignin")):
            problems.append("signed entitlements do not include Sign in with Apple Default")
        if "Default" not in as_list(profile_entitlements.get("com.apple.developer.applesignin")):
            problems.append("embedded profile does not include Sign in with Apple Default")

        signed_domains = set(as_list(signed.get("com.apple.developer.associated-domains")))
        missing_domains = sorted(required_domains - signed_domains)
        if missing_domains:
            problems.append(f"signed associated domains are missing {missing_domains}")
        if "com.apple.developer.associated-domains" not in profile_entitlements:
            problems.append("embedded profile has no associated-domains entitlement")

        if signed.get("aps-environment") != "production":
            problems.append(f"signed aps-environment is {signed.get('aps-environment')}, expected production")
        if profile_entitlements.get("aps-environment") != "production":
            problems.append(
                f"profile aps-environment is {profile_entitlements.get('aps-environment')}, expected production"
            )

    if problems:
        fail(f"{label} failed signing verification:\n- " + "\n- ".join(problems))
    print(f"{label}: distribution signature, embedded profile, and entitlements verified")


plugins_directory = app / "PlugIns"
appexes = sorted(plugins_directory.glob("*.appex")) if plugins_directory.is_dir() else []
extension_ids = []
for appex in appexes:
    extension_id = info_plist(appex).get("CFBundleIdentifier")
    if isinstance(extension_id, str):
        extension_ids.append(extension_id)

if set(extension_ids) != expected_extensions or len(extension_ids) != len(appexes):
    fail(
        "expected app extensions "
        f"{sorted(expected_extensions)}, found {sorted(extension_ids)}"
    )

check_bundle(app, is_main=True)
for appex in appexes:
    check_bundle(appex, is_main=False)
PY

  printf 'Verified IPA: %s, version %s (%s), bundle %s\n' "$DISPLAY_NAME" "$APP_VERSION" "$BUILD_NUMBER" "$BUNDLE_ID"
}

upload_ipa() {
  validate_asc_key_file
  local ipa
  ipa="$(ipa_path)"
  echo "Uploading $(basename "$ipa") to App Store Connect for TestFlight internal testing."
  xcrun altool --upload-app -f "$ipa" \
    --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" \
    --p8-file-path "$ASC_KEY_PATH"
}

case "$MODE" in
  prebuild) prebuild ;;
  archive) archive ;;
  export-ipa) export_ipa ;;
  verify) verify_ipa ;;
  upload) upload_ipa ;;
  *) usage ;;
esac
