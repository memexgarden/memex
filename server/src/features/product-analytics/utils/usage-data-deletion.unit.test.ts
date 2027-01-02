import { expect, test } from "vitest";
import { getUsageDataDeletion } from "./usage-data-deletion";

const PROJECT = `phc_${"TestOnly".repeat(5)}`;

test("no account needs a deletion while Memex has no PostHog project", () => {
  for (const selfHosted of [true, false])
    expect(
      getUsageDataDeletion({ projectKey: "phc_not_set_yet", selfHosted }),
    ).toBe("nobody");
});

test("only memex.garden deletes at PostHog", () => {
  expect(getUsageDataDeletion({ projectKey: PROJECT, selfHosted: false })).toBe(
    "posthog",
  );
  expect(getUsageDataDeletion({ projectKey: PROJECT, selfHosted: true })).toBe(
    "memex-garden",
  );
});
