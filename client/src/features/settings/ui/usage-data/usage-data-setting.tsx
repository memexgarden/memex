import { SETTINGS_CONFIG } from "@app/common/features/users/types";
import { useId } from "react";
import {
  CardFrame,
  CardFrameAction,
  CardFrameDescription,
  CardFrameFooter,
  CardFrameHeader,
  CardFrameTitle,
} from "@/features/core/ui/coss/card";
import { Switch } from "@/features/core/ui/coss/switch";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { UsageDataPromptProps } from "@/features/settings/types";
import { UsageDataChoiceButtons } from "./usage-data-choice-buttons";
import { UsageDataChoiceError } from "./usage-data-choice-error";
import { UsageDataChoiceLogic } from "./usage-data-choice-logic";
import { UsageDataExplanationLink } from "./usage-data-explanation-link";
import { UsageDataQuestionText } from "./usage-data-question-text";

const { label, description } = SETTINGS_CONFIG.productAnalytics;

/** Not shown to a guest or an older account, or where Memex never sends usage data. */
export function UsageDataSetting({
  usageData,
}: Pick<UsageDataPromptProps, "usageData">) {
  const switchId = useId();
  const { status } = useLogicState(usageData);
  const { logic, state } = useLogic({
    LogicClass: UsageDataChoiceLogic,
    deps: { usageData, waitsForIdle: false },
  });
  if (!status?.canChoose) return null;
  // Until a new account answers, hosted Memex counts its use. A switch would
  // show that as off.
  const isOpenQuestion = status.shouldAsk;
  return (
    <CardFrame
      render={<section />}
      id="settings-product-analytics"
      tabIndex={-1}
      aria-label={label}
    >
      <CardFrameHeader
        {...(!isOpenQuestion && {
          render: <label htmlFor={switchId} aria-label={label} />,
          className: "cursor-pointer",
        })}
      >
        <CardFrameTitle render={<h2 />}>{label}</CardFrameTitle>
        <CardFrameDescription>
          {isOpenQuestion ? (
            <>
              <UsageDataQuestionText beforeAnswer={status.beforeAnswer} />{" "}
              <UsageDataExplanationLink />
            </>
          ) : (
            <>
              {description} <UsageDataExplanationLink />
            </>
          )}
        </CardFrameDescription>
        {!isOpenQuestion && (
          <CardFrameAction>
            <Switch
              id={switchId}
              checked={status.consent === "granted"}
              disabled={state.chooseState === "running"}
              onCheckedChange={(enabled) =>
                logic.choose(enabled ? "granted" : "denied")
              }
              aria-label={label}
            />
          </CardFrameAction>
        )}
        {state.chooseError && !isOpenQuestion && (
          <CardFrameDescription role="alert">
            Couldn’t save this setting. Try again.
          </CardFrameDescription>
        )}
      </CardFrameHeader>
      {isOpenQuestion && (
        <CardFrameFooter className="-mt-4">
          {state.chooseError && <UsageDataChoiceError />}
          <div className="max-w-sm">
            <UsageDataChoiceButtons onChoose={logic.choose} />
          </div>
        </CardFrameFooter>
      )}
    </CardFrame>
  );
}
