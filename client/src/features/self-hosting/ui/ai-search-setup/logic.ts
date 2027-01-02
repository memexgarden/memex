import { Effect } from "effect";
import type { AuthServiceInterface } from "@app/common/features/auth/services/types";
import { Logic } from "@app/common/features/core/logic/logic";
import { runTask } from "@app/common/features/core/logic/logic-task";
import { MEMEX_SERVICES_MIN_BALANCE_MICROS } from "@app/common/features/memex-services/types";
import { cachedPrices, initialSetup } from "./initial-state";
import { watchBackfillPayment } from "./watch-backfill-payment";
import type { SearchQualityWarning } from "@app/common/features/search/types";
import type { InstanceFeatureSettings } from "@app/common/features/self-hosting/utils/feature-settings";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import type { ErrorHandlingBackgroundRemoteInterface } from "@/features/error-handling/logic/types";
import { isNativeHostCapabilityAvailable } from "@/features/core/utils/host-environment";
import { getApiUrl } from "@/features/core/utils/api-url";
import {
  AdminUpdateRequestError,
  isAdminAccessRefused,
} from "../../utils/admin-update-error";
import type {
  AdminUpdateCredentials,
  AdminUpdateServiceInterface,
} from "../../services/types";
import type { AiSearchSetupProps, FeatureSettingsReader } from "../../types";
import { MemexGardenFramePlugin } from "../memex-account/memex-garden-frame-plugin";
import { waitForRestartEffect } from "../wait-for-restart";
import type { AiSearchPayment, AiSearchSetupState } from "./types";
import { submitInstanceWrite } from "../submit-instance-write";

export type { AiSearchPayment, AiSearchSetupState };

type Inputs = Pick<
  AiSearchSetupProps,
  "warning" | "openRequest" | "onReady"
> & {
  /** Overrides the current page origin when managing a specific instance. */
  publicOrigin?: string;
};

type Dependencies = {
  auth: Pick<AuthServiceInterface, "refreshIdToken">;
  adminUpdate: AdminUpdateServiceInterface;
  errorHandling: ErrorHandlingBackgroundRemoteInterface;
  features: FeatureSettingsReader;
  initialInputs: Inputs;
};

/** Sets up AI search with an OpenRouter key or the server’s Memex credits, then offers to index earlier saves. */
export class AiSearchSetupLogic extends Logic<
  Dependencies,
  AiSearchSetupState,
  never,
  { frame: MemexGardenFramePlugin }
> {
  readonly instanceUrl = `${getApiUrl()}/dashboard`;
  private readonly instanceScope = new LatestRequest(() => this.signal);
  private instanceSignal = this.signal;
  private readonly loadRequest = new LatestRequest(() => this.signal);
  private readonly prompted = new Set<SearchQualityWarning>();
  private settings: InstanceFeatureSettings | null = null;
  private checkPayment?: (disconnectedOrigin?: string) => void;
  private handledOpenRequest = 0;
  private releasePricesHold: (() => void) | null = null;

  constructor(deps: Dependencies) {
    super({
      deps,
      plugins: {
        frame: ({ adminUpdate, errorHandling }) =>
          new MemexGardenFramePlugin({ adminUpdate, errorHandling }),
      },
      initialState: initialSetup(
        deps.features,
        deps.initialInputs.publicOrigin ?? getApiUrl(),
      ),
    });
  }

  protected override async onInitialize(): Promise<void> {
    this.instanceSignal = this.instanceScope.start();
    this.setState({ offerCheck: "idle" });
    this.registerCleanup(() => {
      this.releasePricesHold?.();
      this.releasePricesHold = null;
    });
    this.registerCleanup(
      this.deps.features.subscribe(() => {
        this.checkPayment?.();
        this.setState(cachedPrices(this.deps.features, this.origin()));
      }),
    );
    this.listen(this.deps.features.events, ({ publicOrigin }) => {
      const settings =
        this.settings ??
        this.deps.features.state.featuresByOrigin[publicOrigin];
      if (!settings?.openRouter.configured) this.checkPayment?.(publicOrigin);
    });
    this.openOnInputs();
  }

  protected onInputsChange(previous: Inputs): void {
    if (previous.publicOrigin !== this.currentInputs.publicOrigin) {
      this.instanceSignal = this.instanceScope.start();
      this.loadRequest.cancel();
      this.releasePricesHold?.();
      this.releasePricesHold = null;
      this.settings = null;
      this.prompted.clear();
      this.plugins.frame.close();
      this.setState(initialSetup(this.deps.features, this.origin()));
    }
    this.openOnInputs();
  }

  private openOnInputs(): void {
    const { warning, openRequest = 0 } = this.currentInputs;
    if (openRequest !== this.handledOpenRequest) {
      this.handledOpenRequest = openRequest;
      this.open();
    }
    if (
      (warning !== "openrouter_key_missing" &&
        warning !== "memex_credits_exhausted") ||
      this.prompted.has(warning)
    ) {
      return;
    }
    this.prompted.add(warning);
    this.open();
  }

  open = (): void => {
    this.setState({ open: true });
    if (this.state.step !== "restarting") void this.load();
  };

  close = (): void => {
    const { step, backfill } = this.state;
    if (step === "backfill") this.loadRequest.cancel();
    // The refresh at 'ready' ran before the new index had any items.
    if (step === "ready" && backfill) this.currentInputs.onReady();
    this.setState({
      open: false,
      apiKey: "",
      apiKeyError: null,
      backfill: false,
    });
    this.plugins.frame.close();
  };

  /** A connection works also when the admin leaves before buying credits. */
  private handleConnected = (): void => {
    if (this.state.open) void this.load();
    else this.currentInputs.onReady();
  };

  private origin(): string {
    return this.currentInputs.publicOrigin ?? getApiUrl();
  }

  load = (): Promise<void> => {
    const signal = this.loadRequest.start();
    this.setState({
      offerCheck: "idle",
      noCreditsLeft: this.currentInputs.warning === "memex_credits_exhausted",
    });
    if (window.location.origin !== this.origin()) {
      this.setState({
        step: "open-instance",
        error: null,
        apiKeyError: null,
      });
      return Promise.resolve();
    }
    this.setState({ step: "loading", error: null, apiKeyError: null });
    return runTask({
      task: () => this.loadEffect(signal),
      signal,
      deps: this.deps,
      name: "load",
    }).then(() => undefined);
  };

  /**
   * Checks for unindexed items after a key or account was added outside this dialog.
   * Opens the confirmation step only when there are unindexed items to ask about.
   */
  offerBackfill = (): Promise<void> => this.checkBackfill(false);

  retryBackfill = (): Promise<void> =>
    this.state.offerCheck === "failed"
      ? this.checkBackfill(true)
      : Promise.resolve();

  private checkBackfill(retry: boolean): Promise<void> {
    const signal = this.loadRequest.start();
    this.checkPayment = watchBackfillPayment({
      features: this.deps.features,
      origin: this.origin(),
      signal,
      invalidate: () => {
        this.loadRequest.cancel();
        this.settings = null;
        this.setState(initialSetup(this.deps.features, this.origin()));
      },
    });
    if (!retry) this.settings = null;
    this.setState({ offerCheck: retry ? "retrying" : "idle" });
    return runTask({
      task: () => this.offerBackfillEffect(signal),
      signal,
      deps: this.deps,
      name: "offerBackfill",
    }).then(() => undefined);
  }

  private offerBackfillEffect(
    signal: AbortSignal,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const credentials = yield* this.credentialsEffect();
      if (signal.aborted) return;
      const origin = credentials.publicOrigin;
      // Retry the count with fresh authorization and the same verified payment settings.
      const settings =
        this.settings ??
        (yield* this.deps.adminUpdate.getFeatures(credentials));
      if (signal.aborted) return;
      const { openRouter, memexServices } = settings;
      if (!this.settings && !openRouter.configured) {
        if (!memexServices.connected) return;
        this.releasePricesHold ??= this.deps.features.holdPrices(origin);
        const [{ balanceMicros }] = yield* Effect.all(
          [
            this.deps.adminUpdate.getMemexServices(credentials),
            Effect.promise(() =>
              this.deps.features.ensurePrices(origin).catch(() => undefined),
            ),
          ],
          { concurrency: "unbounded" },
        );
        if (signal.aborted || balanceMicros === null) return;
        const prices = this.deps.features.state.pricesByOrigin[origin];
        if (
          balanceMicros <
          (prices?.catalog?.rates.ai.minimumMicros ??
            MEMEX_SERVICES_MIN_BALANCE_MICROS)
        ) {
          return;
        }
      }
      this.settings = settings;
      const backfill =
        yield* this.deps.adminUpdate.getSearchBackfill(credentials);
      if (signal.aborted || backfill.unindexedItems === 0) return;
      this.setState({
        ...backfill,
        open: true,
        step: "backfill",
        payment: openRouter.configured ? "openrouter-key" : "memex-credits",
        needsRestart: openRouter.restartRequired,
        error: null,
        apiKeyError: null,
        backfill: false,
      });
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (!signal.aborted) this.setState({ offerCheck: "idle" });
        }),
      ),
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          if (isAdminAccessRefused(error)) {
            this.setState({ offerCheck: "idle" });
            return;
          }
          this.report(error, "offer-backfill");
          this.setState({ offerCheck: "failed" });
        }),
      ),
    );
  }

  private loadEffect(signal: AbortSignal): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const credentials = yield* this.credentialsEffect();
      if (signal.aborted) return;
      const origin = credentials.publicOrigin;
      // The cache records and reports a failure; the copy that needs the price shows it.
      this.releasePricesHold ??= this.deps.features.holdPrices(origin);
      const [settings] = yield* Effect.all(
        [
          this.deps.adminUpdate.getFeatures(credentials),
          Effect.promise(() =>
            this.deps.features.ensurePrices(origin).catch(() => undefined),
          ),
        ],
        { concurrency: "unbounded" },
      );
      if (signal.aborted) return;
      this.settings = settings;
      yield* this.showStepEffect(settings, credentials, signal);
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          if (isAdminAccessRefused(error)) {
            this.setState({ step: "ask-admin" });
            return;
          }
          this.setState({ error: this.report(error, "load") });
        }),
      ),
    );
  }

  /** Loads memex.garden's prices again; the cache records and reports a failure. */
  retryPrices = (): Promise<void> =>
    this.deps.features.refreshPrices(this.origin()).catch(() => undefined);

  private showStepEffect(
    { openRouter, memexServices }: InstanceFeatureSettings,
    credentials: AdminUpdateCredentials,
    signal: AbortSignal,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (!openRouter.configured) {
        if (!memexServices.connected) {
          this.setState({ step: "choose", noCreditsLeft: false });
          return;
        }
        const { balanceMicros } =
          yield* this.deps.adminUpdate.getMemexServices(credentials);
        if (signal.aborted) return;
        if (balanceMicros === null) {
          // The account no longer knows this instance.
          this.setState({ step: "choose", noCreditsLeft: false });
          return;
        }
        const prices = this.deps.features.state.pricesByOrigin[this.origin()];
        if (
          balanceMicros <
          (prices?.catalog?.rates.ai.minimumMicros ??
            MEMEX_SERVICES_MIN_BALANCE_MICROS)
        ) {
          this.setState({ noCreditsLeft: true });
          yield* this.openMemexGardenEffect();
          return;
        }
      }
      const backfill =
        yield* this.deps.adminUpdate.getSearchBackfill(credentials);
      if (signal.aborted) return;
      this.setState({
        ...backfill,
        payment: openRouter.configured ? "openrouter-key" : "memex-credits",
        needsRestart: openRouter.restartRequired,
      });
      if (backfill.unindexedItems === 0 && !openRouter.restartRequired) {
        this.showReady();
        return;
      }
      this.setState({ step: "backfill" });
    });
  }

  private showReady(backfill = false): void {
    this.setState({ step: "ready", backfill });
    this.currentInputs.onReady();
  }

  setPayment = (payment: AiSearchPayment): void => {
    this.setState({ payment, error: null });
  };

  setApiKey = (apiKey: string): void => {
    this.setState({ apiKey, error: null, apiKeyError: null });
  };

  back = (): void => {
    this.setState({
      step: "choose",
      apiKey: "",
      error: null,
      apiKeyError: null,
    });
  };

  submit = (event: { preventDefault(): void }): void => {
    event.preventDefault();
    const { step, payment, unindexedItems } = this.state;
    if (step === "choose") {
      if (payment === "memex-credits") void this.openMemexGarden();
      else {
        this.setState({
          step: this.settings?.editable ? "key" : "managed",
          error: null,
          apiKeyError: null,
        });
      }
    }
    if (step === "key") void this.saveKey();
    if (step === "backfill") void this.finish(unindexedItems > 0);
  };

  private saveKey(): Promise<void> {
    const apiKey = this.state.apiKey.trim();
    if (!apiKey || this.state.saving) return Promise.resolve();
    return this.executeTask("saveKey", () => this.saveKeyEffect(apiKey));
  }

  private saveKeyEffect(apiKey: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const signal = this.instanceSignal;
      this.setState({ saving: true, error: null, apiKeyError: null });
      yield* Effect.uninterruptible(
        // Rule W: a user's OpenRouter key save finishes after unmount.
        submitInstanceWrite({
          signIn: this.credentialsEffect(),
          write: (credentials) =>
            this.deps.adminUpdate.saveFeature({
              ...credentials,
              payload: { setting: "openRouter", apiKey },
            }),
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              const message = this.report(error, "save-key");
              if (signal.aborted) return;
              const isRejectedKey =
                error instanceof AdminUpdateRequestError &&
                error.status === 400;
              this.setState({
                saving: false,
                ...(isRejectedKey
                  ? { apiKeyError: message }
                  : { error: message }),
              });
            }),
          ),
        ),
      );
      if (signal.aborted) return;
      this.setState({ saving: false, apiKey: "" });
      yield* Effect.promise(() => this.load());
    });
  }

  private openMemexGarden(): Promise<void> {
    return this.executeTask("openMemexGarden", () =>
      this.openMemexGardenEffect(),
    );
  }

  private openMemexGardenEffect(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      // The app stores do not allow the sale of credits inside the app.
      if (isNativeHostCapabilityAvailable(window, "nativePurchases")) {
        this.setState({ step: "open-instance" });
        return;
      }
      if (this.state.saving) return;
      const signal = this.instanceSignal;
      this.setState({ saving: true, error: null });
      yield* Effect.gen({ self: this }, function* () {
        yield* this.plugins.frame.openEffect({
          credentials: this.credentialsEffect,
          onConnected: () => {
            if (!signal.aborted) this.handleConnected();
          },
        });
        if (signal.aborted) return;
        this.setState({ step: "memex-garden" });
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            const message = this.report(error, "request-connection");
            if (!signal.aborted) this.setState({ error: message });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (!signal.aborted) this.setState({ saving: false });
          }),
        ),
      );
    });
  }

  finishWithoutBackfill = (): void => {
    void this.finish(false);
  };

  private finish(backfill: boolean): Promise<void> {
    const { settings } = this;
    const { step, saving, needsRestart } = this.state;
    if (step !== "backfill" || saving || !settings) {
      return Promise.resolve();
    }
    this.loadRequest.cancel();
    if (!backfill && !needsRestart) {
      this.showReady();
      return Promise.resolve();
    }
    return this.executeTask("finish", () =>
      this.finishEffect(backfill, settings, needsRestart),
    );
  }

  private finishEffect(
    backfill: boolean,
    settings: InstanceFeatureSettings,
    needsRestart: boolean,
  ): Effect.Effect<void, unknown> {
    const instanceSignal = this.instanceSignal;
    return Effect.gen({ self: this }, function* () {
      const signal = this.signal;
      this.setState(
        needsRestart
          ? { step: "restarting", error: null, backfill }
          : { saving: true, error: null },
      );
      // Rule W: a chosen backfill is queued, and saved settings get the restart
      // that they need, also when the page closes.
      const credentials = yield* submitInstanceWrite({
        signIn: this.credentialsEffect(),
        write: (nextCredentials) =>
          Effect.all([
            backfill
              ? this.deps.adminUpdate.queueSearchBackfill(nextCredentials)
              : Effect.void,
            needsRestart
              ? this.deps.adminUpdate.restart(nextCredentials)
              : Effect.void,
          ]).pipe(Effect.as(nextCredentials)),
      });
      if (instanceSignal.aborted) return;
      if (!needsRestart) {
        if (!signal.aborted) this.showReady(backfill);
        return;
      }
      const restarted = yield* waitForRestartEffect({
        service: this.deps.adminUpdate,
        credentials,
        startedAt: settings.startedAt,
        signal: instanceSignal,
      });
      if (!restarted || instanceSignal.aborted || signal.aborted) return;
      this.setState({ step: "ready" });
      this.currentInputs.onReady();
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          const message = this.report(error, "finish");
          if (!instanceSignal.aborted)
            this.setState({ step: "backfill", error: message });
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (!instanceSignal.aborted) this.setState({ saving: false });
        }),
      ),
    );
  }

  private credentialsEffect = (): Effect.Effect<
    AdminUpdateCredentials,
    unknown
  > =>
    Effect.gen({ self: this }, function* () {
      const publicOrigin = this.origin();
      const session = yield* Effect.tryPromise({
        try: () => this.deps.auth.refreshIdToken(),
        catch: (error) => error,
      });
      return {
        publicOrigin,
        accessToken: session.accessToken,
      };
    });

  private report(error: unknown, action: string): string {
    this.deps.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: {
        context: `self-hosting:ai-search-setup-${action}`,
        errorClass: "yellow",
      },
    });
    return error instanceof Error ? error.message : String(error);
  }
}
