import { describe, expect, test } from "vitest";
import { NO_ANALYTICS_CHOICE, type AnalyticsChoice } from "./access";
import type { Answer } from "./answer";
import { isNewOfOtherTab, settleAnswer } from "./settle-answer";

const ACCOUNT = { created_at: 1_000 };
const BEFORE = "2027-01-01T12:00:00.000Z";
const NOW = "2027-01-02T12:00:00.000Z";
const AFTER = "2027-01-03T12:00:00.000Z";

const own = { analyticsId: null, createdAt: ACCOUNT.created_at };
const other = { analyticsId: "code", createdAt: 2_000 };

const settle = (
  choice: Partial<AnalyticsChoice>,
  config: Partial<Answer> = {},
  isMeasured = true,
) =>
  settleAnswer({
    choice: { ...NO_ANALYTICS_CHOICE, decidedAt: NOW, ...choice },
    account: ACCOUNT,
    config: { consent: null, decidedAt: null, deletionKey: null, ...config },
    isMeasured,
  }).from;

const YES_BEFORE = { consent: "granted", decidedAt: BEFORE } as const;
const YES_AFTER = { consent: "granted", decidedAt: AFTER } as const;
const NO_BEFORE = { consent: "denied", decidedAt: BEFORE } as const;

describe("a no in this browser", () => {
  const no = { consent: "denied" } as const;

  test("of this account is saved, unless the account has it or a later yes", () => {
    const unsaved = { ...no, account: own, isUnsaved: true };
    expect(settle(unsaved)).toBe("save");
    expect(settle(unsaved, YES_BEFORE)).toBe("save");
    expect(settle(unsaved, YES_AFTER)).toBe("account");
    // The page read its settings from before the no.
    const saved = { ...no, account: own };
    expect(settle(saved)).toBe("browser");
    expect(settle(saved, YES_BEFORE)).toBe("browser");
    expect(settle(saved, YES_AFTER)).toBe("account");
  });

  test("of a visitor counts for the person who signs in", () => {
    const visitor = { ...no, isUnsaved: true };
    expect(settle(visitor)).toBe("save");
    expect(settle(visitor, YES_BEFORE)).toBe("save");
    expect(settle(visitor, YES_AFTER)).toBe("account");
  });

  test("of somebody else counts only for an account without an answer", () => {
    for (const choice of [
      { ...no, account: other },
      { ...no, account: other, isUnsaved: true },
      { ...no, isUnsaved: true, leftBy: other.createdAt },
      no,
    ]) {
      expect(settle(choice)).toBe("save");
      expect(settle(choice, YES_BEFORE)).toBe("account");
    }
  });

  test("stays in the browser when the account is no longer measured", () => {
    const left = { ...no, isUnsaved: true, leftBy: other.createdAt };
    expect(settle(left, {}, false)).toBe("browser");
    expect(settle(left, YES_AFTER, false)).toBe("browser");
  });
});

describe("a yes in this browser", () => {
  const yes = { consent: "granted" } as const;

  test("of a visitor counts for a measured account without an answer", () => {
    const visitor = { ...yes, isUnsaved: true };
    expect(settle(visitor)).toBe("save");
    expect(settle(visitor, NO_BEFORE)).toBe("account");
    expect(settle(visitor, {}, false)).toBe("account");
  });

  test("of an account counts only as long as its settings say so", () => {
    expect(settle({ ...yes, account: own })).toBe("account");
    expect(settle({ ...yes, account: other })).toBe("account");
    expect(settle({ ...yes, account: other, isUnsaved: true })).toBe("account");
  });
});

test("without an answer in this browser the account decides", () => {
  expect(settle({ decidedAt: null })).toBe("account");
  expect(settle({ decidedAt: null }, YES_BEFORE)).toBe("account");
});

test("while this tab saves its answer, only a later no of another tab counts", () => {
  const isNew = (answer: Pick<Answer, "consent" | "decidedAt">) =>
    isNewOfOtherTab({
      stored: { ...answer, account: own, isUnsaved: false },
      account: ACCOUNT,
      choice: NO_ANALYTICS_CHOICE,
      saving: {
        accountId: "account",
        answer: { consent: "granted", decidedAt: NOW, deletionKey: null },
        before: { consent: null, decidedAt: null, deletionKey: null },
        isFromBrowser: false,
      },
    });
  expect(isNew({ consent: "denied", decidedAt: AFTER })).toBe(true);
  expect(isNew(NO_BEFORE)).toBe(false);
  expect(isNew(YES_AFTER)).toBe(false);
});
