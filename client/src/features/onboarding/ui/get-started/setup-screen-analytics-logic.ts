import { Logic } from "@app/common/features/core/logic/logic";
import type { SetupScreen } from "@app/common/features/product-analytics/types";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { trackUsage } from "@/features/core/utils/track-usage";

interface SetupScreenAnalyticsDeps {
  bgModules: Pick<
    ExtUIContextType["bgModules"],
    "productAnalytics" | "errorHandling"
  >;
  initialInputs: { screen: SetupScreen | null };
}

/** Records each setup screen that a person reaches, so it shows where they stop. */
export class SetupScreenAnalyticsLogic extends Logic<
  SetupScreenAnalyticsDeps,
  Record<string, never>
> {
  constructor(deps: SetupScreenAnalyticsDeps) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize(): Promise<void> {
    this.trackScreen();
  }

  protected onInputsChange(previous: { screen: SetupScreen | null }): void {
    if (previous.screen !== this.currentInputs.screen) this.trackScreen();
  }

  private trackScreen(): void {
    const { screen } = this.currentInputs;
    if (screen)
      trackUsage(this.deps.bgModules, {
        name: "setup_screen_viewed",
        screen,
      });
  }
}
