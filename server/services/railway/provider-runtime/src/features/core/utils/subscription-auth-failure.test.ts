import { expect, it } from "vitest";
import { subscriptionAuthenticationFailure } from "./subscription-auth-failure";

// Messages of Claude Code 2.1.354 and Codex 0.179.0, copied from their programs.
it.each([
  "Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh. This is usually transient",
  "Failed to refresh OAuth token: can't save to the Keychain.",
  "Failed to refresh token",
])("does not ask for a new sign-in after a temporary failure: %s", (output) => {
  expect(
    subscriptionAuthenticationFailure(new Error("Exit code 1"), output),
  ).toBeUndefined();
});

it.each([
  "Failed to authenticate: OAuth session expired and could not be refreshed",
  "Failed to authenticate: OAuth token revoked. Log in again.",
  "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again",
])("asks for a new sign-in after a clear refusal: %s", (output) => {
  expect(
    subscriptionAuthenticationFailure(new Error("Exit code 1"), output),
  ).toContain("requires authentication");
});
