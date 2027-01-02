import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { scheduleAfterIdle } from "@/features/core/utils/schedule-after-idle";
import type { UsageDataReader } from "@/features/settings/types";

interface UsageDataChoiceState {
  chooseState: TaskState;
  chooseError: string | null;
}

interface UsageDataChoiceDeps {
  usageData: UsageDataReader;
  /** Waits until the page is ready, because the question is not urgent. */
  waitsForIdle: boolean;
}

/** One place that offers the choice: the question or the settings. */
export class UsageDataChoiceLogic extends Logic<
  UsageDataChoiceDeps,
  UsageDataChoiceState
> {
  constructor(deps: UsageDataChoiceDeps) {
    super({
      deps,
      initialState: { chooseState: "pristine", chooseError: null },
    });
  }

  protected async onInitialize(): Promise<void> {
    const ensure = () => {
      void runBoundaryEffect(this.deps.usageData.ensureStatus());
    };
    if (this.deps.waitsForIdle)
      this.registerCleanup(scheduleAfterIdle(ensure, 3_000));
    else ensure();
  }

  choose = (consent: NonNullable<AnalyticsConsent>): Promise<void> =>
    this.executeTask("choose", () => this.deps.usageData.saveChoice(consent));
}
