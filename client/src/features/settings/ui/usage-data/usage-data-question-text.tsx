import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import type { BeforeAnswer } from "@/features/product-analytics/logic/types";

const COUNTED = "clicks, page views and the like";
const ADDED = "extension use and screen recordings of your first 14 days";
const NEVER = "Never what you save.";

/**
 * What happens before an answer, and what each answer changes. A longer text
 * would cover the first button of an empty library on a small phone.
 */
const TEXTS: Record<BeforeAnswer, string> = {
  nothing: `“Allow” sends the makers of Memex clicks, page views, extension use and the like, and screen recordings of your first 14 days, under a code, not your name. ${NEVER} “No thanks” sends none of this.`,
  counted: `We count ${COUNTED}, not who you are. “Allow” adds an account code, ${ADDED}. ${NEVER} “No thanks” stops the count.`,
  connected: `We count ${COUNTED} under a code, not your name. “Allow” adds ${ADDED}. ${NEVER} “No thanks” stops the count.`,
};

export function UsageDataQuestionText({
  beforeAnswer,
}: {
  beforeAnswer: BeforeAnswer;
}) {
  return TEXTS[beforeAnswer];
}

/** For a visitor of the website, who can create an account later. */
const VISITOR_TEXTS: Record<Exclude<BeforeAnswer, "nothing">, string> = {
  counted: `We count ${COUNTED}, not who you are. “Allow” connects them from now on to the account you may create, under a code, and adds ${ADDED}. ${NEVER} “No thanks” stops the count.`,
  connected: `We count ${COUNTED} under a code, not your name, and connect them to the account you may create. “Allow” adds ${ADDED}. ${NEVER} “No thanks” stops the count.`,
};

const ANSWERED_TEXTS: Record<NonNullable<AnalyticsConsent>, string> = {
  granted: `You chose “Allow”. We connect ${COUNTED} to the account you may create, under a code, and add ${ADDED}. ${NEVER}`,
  denied: "You chose “No thanks”. We count nothing in this browser.",
};

export function VisitorQuestionText({
  beforeAnswer,
  consent,
}: {
  beforeAnswer: BeforeAnswer;
  consent: AnalyticsConsent;
}) {
  // A visitor is only asked where something is counted.
  if (beforeAnswer === "nothing") return null;
  return (
    <span role="status">
      {consent ? ANSWERED_TEXTS[consent] : VISITOR_TEXTS[beforeAnswer]}
    </span>
  );
}
