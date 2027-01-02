import { expect, test } from "vitest";
import { getMeasuredServer, normalizeProductAnalyticsConfig } from "../types";

const hosted = {
  publicOrigin: "https://memex.garden",
  posthogProjectKey: "phc_" + "a".repeat(40),
  selfHostedUsageData: undefined,
};
const selfHosted = { ...hosted, publicOrigin: "https://memex.example.com" };

test("a self-hosted server measures use only when it says that it takes part", () => {
  expect(getMeasuredServer(hosted)).toBe("hosted");
  expect(getMeasuredServer({ ...selfHosted, selfHostedUsageData: true })).toBe(
    "self-hosted",
  );
  for (const selfHostedUsageData of [undefined, false])
    expect(
      getMeasuredServer({ ...selfHosted, selfHostedUsageData }),
    ).toBeNull();
  expect(
    getMeasuredServer({
      ...hosted,
      publicOrigin: undefined,
      selfHostedUsageData: true,
    }),
  ).toBeNull();
});

test("nothing measures use without a real project key", () => {
  const posthogProjectKey = "phc_not_set_yet";
  expect(getMeasuredServer({ ...hosted, posthogProjectKey })).toBeNull();
  expect(
    getMeasuredServer({
      ...selfHosted,
      posthogProjectKey,
      selfHostedUsageData: true,
    }),
  ).toBeNull();
});

test("an account that said no later keeps the key of its yes", () => {
  const deletionKey = "5e".repeat(32);
  const decidedAt = "2027-01-02T00:00:00.000Z";
  const no = { consent: "denied", decidedAt } as const;
  expect(normalizeProductAnalyticsConfig({ ...no, deletionKey })).toEqual({
    ...no,
    deletionKey,
  });
  expect(normalizeProductAnalyticsConfig(no).deletionKey).toBeNull();
});
