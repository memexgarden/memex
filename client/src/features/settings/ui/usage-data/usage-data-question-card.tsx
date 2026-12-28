import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import type { ReactNode } from "react";
import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/features/core/ui/coss/card";
import { UsageDataChoiceButtons } from "./usage-data-choice-buttons";
import { UsageDataExplanationLink } from "./usage-data-explanation-link";

/** The question, on the website and in Memex. */
export function UsageDataQuestionCard({
  titleId,
  text,
  notice,
  isExplained = false,
  onChoose,
}: {
  titleId: string;
  text: ReactNode;
  /** Above the buttons, such as a failure to save. */
  notice?: ReactNode;
  /** The page around it already explains it. */
  isExplained?: boolean;
  onChoose: (consent: NonNullable<AnalyticsConsent>) => unknown;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle
          // The page that explains it shows the question inside an `h3` topic.
          render={isExplained ? <h4 id={titleId} /> : <h2 id={titleId} />}
        >
          Help us improve Memex?
        </CardTitle>
        <CardDescription>
          {text}
          {!isExplained && (
            <>
              {" "}
              <UsageDataExplanationLink />
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardPanel>
        {notice}
        <UsageDataChoiceButtons onChoose={onChoose} />
      </CardPanel>
    </Card>
  );
}
