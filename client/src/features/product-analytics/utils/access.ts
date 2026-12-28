import {
  MEASURED_DAYS,
  type ProductAnalyticsConfig,
} from "@app/common/features/product-analytics/types";
import type { UserDoc } from "@app/common/features/users/types";
import type { BeforeAnswer } from "../logic/types";
import type { AnalyticsAccess } from "../services/types";

const FIRST_DAYS_MS = MEASURED_DAYS * 24 * 60 * 60 * 1000;

export interface AnalyticsAccount {
  /** Only while the use is connected to the account. The browser keeps no code otherwise. */
  analyticsId: string | null;
  /** When the account was created, in milliseconds. */
  createdAt: number;
}

/** What this browser knows. Pages without a session, such as the website, read it. */
export interface AnalyticsChoice extends Pick<
  ProductAnalyticsConfig,
  "consent" | "decidedAt"
> {
  /** The signed-in account. Null for a visitor. */
  account: AnalyticsAccount | null;
  /** No account has it yet: one of a visitor, or a no of a page that closed first. */
  isUnsaved: boolean;
  /**
   * Whose unsaved no this is after a sign-out, as the time when the account was
   * created. It must not replace the yes of somebody else.
   */
  leftBy?: number;
}

export const NO_ANALYTICS_CHOICE: AnalyticsChoice = {
  consent: null,
  decidedAt: null,
  account: null,
  isUnsaved: false,
};

export const getEndOfFirstDays = (createdAt: number) =>
  createdAt + FIRST_DAYS_MS;

/** Only the use of a new account is measured. */
export const isInFirstDays = (
  { created_at }: Pick<UserDoc, "created_at">,
  now: number,
) => now < getEndOfFirstDays(created_at);

/** Whether the use of an account goes under its code, once the code is known. */
export const isConnected = (
  consent: AnalyticsChoice["consent"],
  beforeAnswer: BeforeAnswer,
) =>
  consent === "granted" || (consent === null && beforeAnswer === "connected");

/** `beforeAnswer` is null where no use is measured. */
export function getAnalyticsAccess(
  { consent, account }: AnalyticsChoice,
  now: number,
  beforeAnswer: BeforeAnswer | null,
): AnalyticsAccess {
  if (!beforeAnswer || consent === "denied") return { mode: "off" };
  const endsAt = account && getEndOfFirstDays(account.createdAt);
  if (endsAt !== null && now >= endsAt) return { mode: "off" };
  if (isConnected(consent, beforeAnswer)) {
    if (account?.analyticsId && endsAt !== null)
      return {
        mode: "identified",
        analyticsId: account.analyticsId,
        endsAt,
        isRecorded: consent === "granted",
      };
    if (!account && beforeAnswer !== "nothing") return { mode: "visitor" };
  }
  if (beforeAnswer === "nothing") return { mode: "off" };
  return { mode: "anonymous", endsAt };
}

/** What the browser keeps while nothing is sent under the code. */
export function withoutAnalyticsId(choice: AnalyticsChoice): AnalyticsChoice {
  const { account } = choice;
  return { ...choice, account: account && { ...account, analyticsId: null } };
}

/**
 * What an answer in this browser means after a sign-out. A yes was one of the
 * person who left. A no stays for whoever comes next.
 */
export function getChoiceAfterSignOut(
  choice: AnalyticsChoice,
): AnalyticsChoice {
  const { account, consent, decidedAt, isUnsaved } = choice;
  if (!account) return choice;
  if (consent !== "denied") return NO_ANALYTICS_CHOICE;
  const no = { consent, decidedAt, account: null, isUnsaved };
  return isUnsaved ? { ...no, leftBy: account.createdAt } : no;
}
