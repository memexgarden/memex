import type { ProductAnalyticsConfig } from "@app/common/features/product-analytics/types";

/** What the account keeps about its choice, or will keep once it is saved. */
export interface Answer extends ProductAnalyticsConfig {
  /** The account does not have it yet. It stays with the browser until then. */
  isUnsaved?: boolean;
}

/** An answer on its way to the settings of the account. */
export interface PendingSave {
  accountId: string;
  /** What the account says instead, once this is saved. */
  answer: Answer;
  /** What applies until a yes is saved, and again when the save fails. */
  before: Answer;
  /**
   * Found in this browser, which keeps it until the account has it: the answer
   * of a visitor, or a no of a page that closed before it was saved.
   */
  isFromBrowser: boolean;
}

export const isOlder = (
  one: Pick<Answer, "decidedAt">,
  other: Pick<Answer, "decidedAt">,
): boolean => (one.decidedAt ?? "") < (other.decidedAt ?? "");

/** Settings that arrive can be older than what this page knows. */
export function getNewest(known: Answer | undefined, read: Answer): Answer {
  if (!known || !isOlder(read, known)) return read;
  // A no always counts, also when the clock of another device is late.
  return read.consent === "denied" ? { ...known, consent: "denied" } : known;
}

/** After the answer that it replaces, also when that came from a clock that is ahead. */
export function getDecisionTime(
  now: number,
  { decidedAt }: Pick<Answer, "decidedAt">,
): string {
  const before = Date.parse(decidedAt ?? "") || 0;
  return new Date(Math.max(now, before + 1)).toISOString();
}

/**
 * A later no from elsewhere stays, and so does the key of the first yes. The yes
 * of a visitor replaces no no of the account, which the page may not know yet.
 */
export function mergeAnswer(
  stored: ProductAnalyticsConfig,
  { consent, decidedAt, deletionKey }: Answer,
  { isFromBrowser }: Pick<PendingSave, "isFromBrowser">,
): ProductAnalyticsConfig {
  const isWeak = isFromBrowser && consent === "granted";
  if (stored.consent === "denied" && (isWeak || isOlder({ decidedAt }, stored)))
    return stored;
  return { consent, decidedAt, deletionKey: stored.deletionKey ?? deletionKey };
}
