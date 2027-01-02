import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { Logic } from "@app/common/features/core/logic/logic";
import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import type { SearchPerformanceEvent } from "@app/common/features/search-performance/types";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import type { OnboardingBackgroundEvent } from "@/features/onboarding/logic/types";
import type { PageInteractionsEvent } from "@/features/page-interactions/logic/types";

const NEW_STEP_MS = 30_000;

type Source<Event> = { events: Pick<EventEmitter<Event>, "listen"> };

export interface UsageEventsBackgroundDeps {
  pageInteractions: Source<PageInteractionsEvent>;
  errorHandling: Source<ErrorHandlingBackgroundEvent>;
  onboarding: Source<OnboardingBackgroundEvent>;
  isFirstPageAfterInstall: boolean;
  track: (event: ProductAnalyticsEvent) => void;
  now: () => number;
}

/**
 * Decides which events of Memex count as use, and turns each into one that
 * holds only fixed words, counts and flags.
 */
export class UsageEventsBackgroundLogic extends Logic<
  UsageEventsBackgroundDeps,
  Record<string, never>
> {
  private readonly knownSteps = new Set<string>();

  constructor(deps: UsageEventsBackgroundDeps) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize(): Promise<void> {
    const { pageInteractions, errorHandling, onboarding, track } = this.deps;
    this.listen(pageInteractions.events, (event) => {
      if (event.type === "entityCreated")
        track({ name: "item_saved", content_type: event.entity.type });
    });
    this.listen(errorHandling.events, (event) => {
      if (event.type !== "captureError") return;
      const { context, errorClass } = event.options;
      track({
        name: "error_happened",
        context: context ?? "",
        severity: errorClass,
      });
    });
    this.listen(onboarding.events, ({ onboardingPath }) =>
      this.trackSteps(onboardingPath?.progress ?? {}),
    );
    if (this.deps.isFirstPageAfterInstall)
      track({ name: "extension_installed" });
  }

  trackExtensionOpened(): void {
    this.deps.track({
      name: "extension_action",
      action: "open extension",
      succeeded: true,
      duration_ms: 0,
    });
  }

  trackSearch({ mode, outcome, resultCount }: SearchPerformanceEvent): void {
    this.deps.track({
      name: "search_run",
      mode,
      outcome,
      result_count: resultCount ?? 0,
    });
  }

  private trackSteps(progress: object): void {
    for (const [step, at] of Object.entries(progress)) {
      // The event repeats all earlier steps, with the time of each.
      if (!at || this.deps.now() - Date.parse(at) > NEW_STEP_MS) continue;
      if (this.knownSteps.has(`${step} ${at}`)) continue;
      this.knownSteps.add(`${step} ${at}`);
      this.deps.track(
        step === "questionnaire"
          ? { name: "setup_finished" }
          : { name: "tutorial_step_completed", step },
      );
    }
  }
}
