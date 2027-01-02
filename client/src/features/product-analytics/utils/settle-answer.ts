import type { UserDoc } from "@app/common/features/users/types";
import { getChoiceAfterSignOut, type AnalyticsChoice } from "./access";
import { isOlder, type Answer, type PendingSave } from "./answer";

/**
 * Which answer counts when an account signs in or its settings change.
 * `account`: what its settings say.
 * `browser`: a no in this browser, which the settings do not need or have.
 * `save`: the answer in this browser, which the account must still get. The
 * person is not asked again.
 */
export type SettledAnswer =
  { from: "account" } | { from: "browser" | "save"; answer: AnalyticsChoice };

export function settleAnswer({
  choice,
  account,
  config,
  isMeasured,
}: {
  /** What this browser knows. */
  choice: AnalyticsChoice;
  account: Pick<UserDoc, "created_at">;
  /** What the settings say. They can be old. */
  config: Answer;
  /** False after the first days. The account then gets no answer. */
  isMeasured: boolean;
}): SettledAnswer {
  const isOfAccount = choice.account?.createdAt === account.created_at;
  const answer = isOfAccount ? choice : getChoiceAfterSignOut(choice);
  const { consent, isUnsaved, leftBy = account.created_at } = answer;
  if (consent === "denied") {
    // A visitor is taken for the person who signs in.
    const isOwn = isOfAccount || (isUnsaved && leftBy === account.created_at);
    const isLater = isOwn && isOlder(config, answer);
    // The account has it, and the page read its settings from before.
    if (!isMeasured || (isLater && !isUnsaved))
      return { from: "browser", answer };
    if (isLater || !config.consent) return { from: "save", answer };
  }
  // A saved yes counts only as long as the account says so.
  const isYesOfVisitor = consent === "granted" && isUnsaved;
  return isYesOfVisitor && isMeasured && !config.consent
    ? { from: "save", answer }
    : { from: "account" };
}

/** Whether the answer that another tab left for this account counts here. */
export function isNewOfOtherTab({
  stored,
  account,
  choice,
  saving,
}: {
  stored: AnalyticsChoice;
  account: Pick<UserDoc, "created_at">;
  choice: AnalyticsChoice;
  saving: PendingSave | null;
}): boolean {
  const isSameAccount = stored.account?.createdAt === account.created_at;
  // That tab still saves its answer, and can fail.
  if (!isSameAccount || !stored.consent || stored.isUnsaved) return false;
  const isNo = stored.consent === "denied";
  if (saving && !(isNo && isOlder(saving.answer, stored))) return false;
  // Otherwise that tab still reads old settings of the account.
  return !isOlder(stored, choice);
}
