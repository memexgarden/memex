import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { useId, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/features/core/ui/coss/lib/utils";
import type { WebsiteUsageQuestionProps } from "@/features/settings/types";
import { UsageDataQuestionCard } from "./usage-data-question-card";
import { VisitorQuestionText } from "./usage-data-question-text";

/** Asks a visitor of the website where the law wants a yes first. */
export function WebsiteUsageQuestion({
  question,
  isInText = false,
}: Pick<WebsiteUsageQuestionProps, "question"> & { isInText?: boolean }) {
  const titleId = useId();
  const { beforeAnswer, consent, isOpen } = useLogicState(question);
  if (!isOpen) return null;
  return (
    <aside
      aria-labelledby={titleId}
      // The footer leaves room for the card, so that it hides no link there.
      data-usage-question={isInText ? undefined : true}
      className={cn(
        "max-w-sm",
        !isInText &&
          "fixed inset-x-4 bottom-4 z-40 mx-auto animate-in fade-in duration-300 sm:right-auto sm:mx-0",
      )}
    >
      <UsageDataQuestionCard
        titleId={titleId}
        text={
          <VisitorQuestionText beforeAnswer={beforeAnswer} consent={consent} />
        }
        isExplained={isInText}
        onChoose={question.choose}
      />
    </aside>
  );
}

/** The text can load after this file, and React can replace its elements. */
function followPage(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/**
 * The same question in the text of the page that explains it. It stays there
 * after an answer, so that everyone can say no at any time.
 */
export function WebsiteUsageQuestionInText({
  question,
  placeId,
}: WebsiteUsageQuestionProps) {
  const place = useSyncExternalStore(followPage, () =>
    document.getElementById(placeId),
  );
  return (
    place &&
    createPortal(<WebsiteUsageQuestion question={question} isInText />, place)
  );
}
