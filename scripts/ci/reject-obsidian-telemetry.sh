#!/usr/bin/env bash
# Fails when the built Obsidian plugin contains code that reports errors or
# usage. Obsidian does not accept client-side telemetry. The release and the
# "Distribution builds" job of pull requests run it after the build.
set -euo pipefail

bundle=${1:-dist/client/obsidian/main.js}
test -s "$bundle"
found=$(grep -Eo 'sentry|BrowserClient|captureException|posthog\.com' "$bundle" | sort | uniq -c || true)
if [ -n "$found" ]; then
  printf 'The Obsidian plugin contains telemetry code:\n%s\n' "$found" >&2
  exit 1
fi
