import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { LogicPlugin } from "@app/common/features/core/logic/logic-plugin";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import { createReader } from "@/features/core/logic/global-reader";
import type {
  UsageDataChoiceClient,
  UsageDataGlobalPluginInterface,
  UsageDataReader,
  UsageDataState,
} from "@/features/settings/types";

/** The choice about usage data, which the question and the settings share. */
export class UsageDataGlobalPlugin
  extends LogicPlugin<{ client: UsageDataChoiceClient }, UsageDataState>
  implements UsageDataGlobalPluginInterface
{
  private followedIn: AbortSignal | null = null;
  private readonly reads = new LatestRequest(() => this.signal);

  readonly reader: UsageDataReader = createReader(this, {
    ensureStatus: () => this.ensureStatus(),
    saveChoice: (consent: NonNullable<AnalyticsConsent>) =>
      this.saveChoice(consent),
  });

  constructor(deps: { client: UsageDataChoiceClient }) {
    super({ deps, initialState: { status: null } });
  }

  reset(): void {
    this.show(null);
    if (this.followedIn === this.signal)
      void runBoundaryEffect(this.ensureStatus());
  }

  private ensureStatus(): Effect.Effect<void> {
    return Effect.suspend(() => {
      // Only a page that offers the choice listens, once in each run.
      if (this.followedIn !== this.signal) {
        this.followedIn = this.signal;
        this.listen(this.deps.client.events, ({ status }) => this.show(status));
      }
      const signal = this.reads.start();
      return Effect.tryPromise({
        try: () => this.deps.client.getStatus(),
        catch: (error) => error,
      }).pipe(
        Effect.map((status) => {
          if (!signal.aborted) this.show(status);
        }),
        // The question stays away. The background part reports the failure.
        Effect.catch(() => Effect.void),
      );
    });
  }

  /** An older read must not replace it. */
  private show(status: UsageDataState["status"]): void {
    this.reads.cancel();
    this.setState({ status });
  }

  private saveChoice(
    consent: NonNullable<AnalyticsConsent>,
  ): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const { status: before } = this.state;
      if (!before) return Effect.void;
      const chosen = { ...before, consent, shouldAsk: false };
      this.show(chosen);
      return Effect.tryPromise({
        try: () => this.deps.client.setConsent(consent),
        catch: (error) => error,
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            // A status that came meanwhile is newer, also of another account.
            if (this.state.status === chosen) this.show(before);
          }),
        ),
      );
    }).pipe(Effect.uninterruptible);
  }
}
