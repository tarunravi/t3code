#!/usr/bin/env bash
set -euo pipefail
set +x

missing=""
[ -n "${ASC_KEY_ID:-}" ] || missing="$missing ASC_KEY_ID"
[ -n "${ASC_ISSUER_ID:-}" ] || missing="$missing ASC_ISSUER_ID"
[ -n "${ASC_API_KEY_P8:-}" ] || missing="$missing ASC_API_KEY_P8"
if [ -n "$missing" ]; then
  echo "::error::Missing required repository secrets:$missing"
  exit 1
fi

case "$ASC_KEY_ID" in
  *[!A-Za-z0-9]*)
    echo "::error::ASC_KEY_ID must contain only letters and digits."
    exit 1
    ;;
esac

[ -n "${ASC_KEY_PATH:-}" ] || {
  echo "::error::ASC_KEY_PATH is required."
  exit 1
}

umask 077
python3 - <<'PY'
import os
import pathlib

key = os.environ["ASC_API_KEY_P8"].strip()
if "\\n" in key:
    key = key.replace("\\n", "\n")
if "-----BEGIN PRIVATE KEY-----" not in key or "-----END PRIVATE KEY-----" not in key:
    raise SystemExit(
        "ASC_API_KEY_P8 does not look like a complete PEM private key; check the secret formatting without printing it."
    )

key_path = pathlib.Path(os.environ["ASC_KEY_PATH"])
key_path.parent.mkdir(parents=True, exist_ok=True)
key_path.write_text(key + "\n")
key_path.chmod(0o600)
PY

echo "App Store Connect API key material is in place (contents hidden)."
