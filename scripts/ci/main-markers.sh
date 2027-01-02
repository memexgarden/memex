#!/usr/bin/env bash
# The step "Look for markers of a passed pull request" of the action
# .github/actions/memex-find-markers. Its comment there gives the reason.
set -eo pipefail

lookup_key() {
  local label="$1"
  local key="$2"
  if ! count=$(KEY="$key" gh api "repos/$GITHUB_REPOSITORY/actions/caches?key=$key" --jq '[.actions_caches[] | select(.key == env.KEY)] | length'); then
    echo "::warning::Cache lookup failed for $label, so the job runs."
    count=0
  fi
}

lookup() {
  local name="$1"
  local key="$2"
  local selected="${3:-}"
  if [ -z "$key" ]; then
    echo "$name=false" >> "$GITHUB_OUTPUT"
    return
  fi
  lookup_key "$name" "$key"
  if [ "$count" -eq 0 ] && [ "${ALLOW_SELECTED:-false}" = "true" ] && [ -n "$selected" ]; then
    lookup_key "$name (selected)" "$selected"
  fi
  if [ "$count" -gt 0 ]; then found=true; else found=false; fi
  echo "$name=$found" >> "$GITHUB_OUTPUT"
}
lookup client-found "$CLIENT_KEY" "${CLIENT_SELECTED_KEY:-}"
lookup server-unit-found "$SERVER_UNIT_KEY" "${SERVER_UNIT_SELECTED_KEY:-}"
lookup backend-found "$BACKEND_KEY" "${BACKEND_SELECTED_KEY:-}"
lookup mobile-provider-found "$MOBILE_PROVIDER_KEY" "${MOBILE_PROVIDER_SELECTED_KEY:-}"
lookup scripts-found "$SCRIPTS_KEY"
lookup browser-found "$BROWSER_KEY" "${BROWSER_SELECTED_KEY:-}"
lookup live-start-found "$LIVE_START_KEY"
lookup distributions-found "$DISTRIBUTIONS_KEY"
lookup self-hosted-found "$SELF_HOSTED_KEY"
