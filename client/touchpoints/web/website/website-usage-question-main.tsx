import { createRoot } from "react-dom/client";
import { USAGE_QUESTION_PLACE_ID } from "@/features/legal/utils/usage-question-place";
import {
  WebsiteUsageQuestion,
  WebsiteUsageQuestionInText,
} from "@/features/settings/ui/usage-data/website-usage-question";
import type { WebsiteUsageQuestionProps } from "@/features/settings/types";

/** Beside the page and not part of it, so that no page waits for it. */
export function showWebsiteUsageQuestion(
  question: WebsiteUsageQuestionProps["question"],
  { isInPolicy }: { isInPolicy: boolean },
): void {
  const root = document.createElement("div");
  document.body.append(root);
  createRoot(root).render(
    isInPolicy ? (
      <WebsiteUsageQuestionInText
        question={question}
        placeId={USAGE_QUESTION_PLACE_ID}
      />
    ) : (
      <WebsiteUsageQuestion question={question} />
    ),
  );
}
