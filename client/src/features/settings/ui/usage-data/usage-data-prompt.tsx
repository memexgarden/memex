import { useId } from "react";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { UsageDataPromptProps } from "@/features/settings/types";
import { UsageDataChoiceError } from "./usage-data-choice-error";
import { UsageDataChoiceLogic } from "./usage-data-choice-logic";
import { UsageDataQuestionCard } from "./usage-data-question-card";
import { UsageDataQuestionText } from "./usage-data-question-text";

/** Asks a new account once. The page stays usable meanwhile. */
export function UsageDataPrompt({ usageData, place }: UsageDataPromptProps) {
  const titleId = useId();
  const { status } = useLogicState(usageData);
  const { logic, state } = useLogic({
    LogicClass: UsageDataChoiceLogic,
    deps: { usageData, waitsForIdle: true },
  });
  if (!status?.shouldAsk) return null;
  return (
    // At the left, because the card that offers the extension is at the right,
    // and as wide as the filters that it covers.
    // On a phone and in a narrow setup window it waits while it would cover what
    // the screen is for.
    <aside
      aria-labelledby={titleId}
      data-usage-question={true}
      className={cn(
        "fixed inset-x-4 bottom-(--usage-data-bottom) z-40 mx-auto max-w-sm animate-in fade-in duration-300",
        place === "library"
          ? "right-auto bottom-4 left-16 w-66"
          : "max-lg:in-has-data-hold-usage-question:invisible",
        place === "setup" &&
          "lg:right-auto lg:bottom-4 lg:left-4 lg:w-(--usage-data-setup-width)",
      )}
      style={
        {
          "--usage-data-bottom":
            "calc(5rem + var(--memex-native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))",
          // Fits beside the card of the setup, which is 32rem wide.
          "--usage-data-setup-width": "min(20rem, 50vw - 18rem)",
        } as Record<string, string>
      }
    >
      <UsageDataQuestionCard
        titleId={titleId}
        text={<UsageDataQuestionText beforeAnswer={status.beforeAnswer} />}
        notice={state.chooseError && <UsageDataChoiceError />}
        onChoose={logic.choose}
      />
    </aside>
  );
}
