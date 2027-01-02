import { describe, expect, test } from "vitest";
import type { BeforeAnswer } from "../logic/types";
import {
  getAnalyticsAccess,
  getChoiceAfterSignOut,
  NO_ANALYTICS_CHOICE,
  type AnalyticsChoice,
} from "./access";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-01-31T12:00:00Z");
const choose = (choice: Partial<AnalyticsChoice>): AnalyticsChoice => ({
  ...NO_ANALYTICS_CHOICE,
  ...choice,
});
const account = (days: number) => ({
  analyticsId: "code",
  createdAt: NOW - days * DAY,
});
const getMode = (
  choice: Partial<AnalyticsChoice>,
  beforeAnswer: BeforeAnswer | null,
) => getAnalyticsAccess(choose(choice), NOW, beforeAnswer).mode;

describe("what may be sent", () => {
  test.each<{
    beforeAnswer: BeforeAnswer | null;
    person: string;
    choice: Partial<AnalyticsChoice>;
    none: string;
    yes: string;
  }>([
    {
      beforeAnswer: "counted",
      person: "a visitor",
      choice: {},
      none: "anonymous",
      yes: "visitor",
    },
    {
      beforeAnswer: "connected",
      person: "a visitor",
      choice: {},
      none: "visitor",
      yes: "visitor",
    },
    {
      beforeAnswer: "nothing",
      person: "a visitor",
      choice: {},
      none: "off",
      yes: "off",
    },
    {
      beforeAnswer: "counted",
      person: "a new account",
      choice: { account: account(13) },
      none: "anonymous",
      yes: "identified",
    },
    {
      beforeAnswer: "connected",
      person: "a new account",
      choice: { account: account(13) },
      none: "identified",
      yes: "identified",
    },
    {
      beforeAnswer: "nothing",
      person: "a new account",
      choice: { account: account(13) },
      none: "off",
      yes: "identified",
    },
    {
      beforeAnswer: "connected",
      person: "an account after its first 14 days",
      choice: { account: account(14) },
      none: "off",
      yes: "off",
    },
    {
      beforeAnswer: null,
      person: "a new account where no use is measured",
      choice: { account: account(1) },
      none: "off",
      yes: "off",
    },
  ])(
    "of $person, with $beforeAnswer before an answer",
    ({ beforeAnswer, choice, none, yes }) => {
      expect(getMode(choice, beforeAnswer)).toBe(none);
      expect(getMode({ ...choice, consent: "granted" }, beforeAnswer)).toBe(
        yes,
      );
      expect(getMode({ ...choice, consent: "denied" }, beforeAnswer)).toBe(
        "off",
      );
    },
  );

  test("records only after a yes, and ends 14 days after signup", () => {
    const end = NOW + DAY;
    const person = { account: account(13) };
    expect(getAnalyticsAccess(choose(person), NOW, "counted")).toEqual({
      mode: "anonymous",
      endsAt: end,
    });
    const connected = { mode: "identified", analyticsId: "code", endsAt: end };
    expect(getAnalyticsAccess(choose(person), NOW, "connected")).toEqual({
      ...connected,
      isRecorded: false,
    });
    expect(
      getAnalyticsAccess(
        choose({ ...person, consent: "granted" }),
        NOW,
        "counted",
      ),
    ).toEqual({ ...connected, isRecorded: true });
  });
});

test("a sign-out keeps a no, but no yes that an account used", () => {
  const signedIn = { account: account(1), decidedAt: "2027-01-30T12:00:00Z" };
  const after = (choice: Partial<AnalyticsChoice>) =>
    getChoiceAfterSignOut(choose({ ...signedIn, ...choice }));
  expect(after({ consent: "granted" })).toEqual(NO_ANALYTICS_CHOICE);
  expect(after({ consent: "denied" })).toMatchObject({
    consent: "denied",
    account: null,
  });
  expect(after({ consent: "granted", isUnsaved: true })).toEqual(
    NO_ANALYTICS_CHOICE,
  );
  const visitor = { account: null, consent: "granted" } as const;
  expect(after(visitor)).toMatchObject(visitor);
});
