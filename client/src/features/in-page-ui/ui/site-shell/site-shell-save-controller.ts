import { Effect, Result } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { GlobalUIContentProcessingController } from "@/features/global-ui-state/ui/global-ui-content-processing-controller";
import type { GlobalUIPartDeps } from "@/features/global-ui-state/ui/global-ui-host";
import { GlobalUISaveNotificationController } from "@/features/global-ui-state/ui/global-ui-save-notification-controller";
import type { PageInteractionsEvent } from "@/features/page-interactions/logic/types";
import type {
  SiteShellBackground,
  SiteShellServices,
  SiteShellState,
} from "./types";

type SaveEvent = Extract<ExtUIEvent, { type: "showSaveNotification" }>;

export interface SiteShellSaveDeps {
  bgModules: Pick<SiteShellBackground, "errorHandling" | "pageInteractions">;
  events: EventEmitter<ExtUIEvent>;
  services: SiteShellServices;
  addContentEntitiesToCache(entities: ContentEntity[]): void;
  getSignal(): AbortSignal;
  getState(): Readonly<SiteShellState>;
  setState(updates: Partial<SiteShellState>): void;
}

/** The message about a saved post, without the tags and the credits. */
export class SiteShellSaveController {
  private readonly notifications: GlobalUISaveNotificationController;
  /** One shared load. Each run of it gives the same controller. */
  private processing: Effect.Effect<
    GlobalUIContentProcessingController,
    unknown
  > | null = null;

  /** The saves that did not end, also after `cleanUp`. */
  private readonly pending = new Set<string>();
  private onSettled: (() => void)[] = [];

  constructor(private readonly deps: SiteShellSaveDeps) {
    // The tags and the credits belong to the full in-page UI.
    this.notifications = new GlobalUISaveNotificationController({
      ...this.sharedDeps(),
      trackContentProcessing: (...args) =>
        this.withProcessing((controller) =>
          controller.trackContentProcessing(...args),
        ),
    } as GlobalUIPartDeps);
  }

  private sharedDeps(): Partial<GlobalUIPartDeps> {
    const { deps } = this;
    return {
      addContentEntitiesToCache: deps.addContentEntitiesToCache,
      bgModules: deps.bgModules as GlobalUIPartDeps["bgModules"],
      events: deps.events,
      emitSharedEvent: (event) => deps.events.emitDetached(event),
      getSignal: deps.getSignal,
      getState: deps.getState,
      reportContentProcessingError: this.reportError,
      setSharedState: (updates) =>
        deps.setState(updates as Partial<SiteShellState>),
    };
  }

  private reportError = (error: unknown, context: string): void =>
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });

  /** Most saves end at once, so the code that follows a slow one loads late. */
  private withProcessing(
    use: (controller: GlobalUIContentProcessingController) => void,
  ): void {
    void runBoundaryEffect(
      this.useProcessingEffect(use, this.deps.getSignal()),
    );
  }

  private useProcessingEffect(
    use: (controller: GlobalUIContentProcessingController) => void,
    signal: AbortSignal,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const load = (this.processing ??= yield* Effect.cached(
        this.loadProcessingEffect(),
      ));
      const loaded = yield* Effect.result(load);
      if (Result.isSuccess(loaded)) {
        if (!signal.aborted) use(loaded.success);
        return;
      }
      // The next slow save loads it again.
      if (this.processing === load) this.processing = null;
      this.reportError(loaded.failure, "site-shell:load-content-processing");
      if (signal.aborted) return;
      // The full in-page UI shows it, and follows the save itself.
      this.deps.events.emitDetached({
        type: "showError",
        errorCategory: "yellow",
        message: "Could not load updates for the saved page.",
      });
    });
  }

  private loadProcessingEffect(): Effect.Effect<
    GlobalUIContentProcessingController,
    unknown
  > {
    return Effect.gen({ self: this }, function* () {
      const module = yield* Effect.tryPromise({
        try: () =>
          import("@/features/global-ui-state/ui/global-ui-content-processing-controller"),
        catch: (error) => error,
      });
      return new module.GlobalUIContentProcessingController({
        ...this.sharedDeps(),
        services: this.deps.services,
        // The shell shows no tags, so it needs no rules for them.
        plugins: {
          autoTagging: { loadRulesIntoCache: () => Promise.resolve() },
        },
        showFullScreenOverlay: (
          overlayType: string,
          props?: Record<string, unknown>,
        ) =>
          this.deps.events.emitDetached({
            type: "openFullScreenOverlay",
            overlayType,
            props,
          }),
      } as unknown as GlobalUIPartDeps);
    });
  }

  track(event: SaveEvent): void {
    const id = "saveRequest" in event ? event.saveRequest?.id : undefined;
    if (!id) return;
    if (event.status === "saving") {
      this.pending.add(id);
      return;
    }
    this.pending.delete(id);
    if (this.pending.size > 0) return;
    for (const resolve of this.onSettled.splice(0)) resolve();
  }

  waitForPending(): Promise<void> {
    if (this.pending.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.onSettled.push(resolve));
  }

  show(event: SaveEvent): void {
    const { notificationType, status } = event;
    this.notifications.showSaveNotification({
      type: notificationType,
      status,
      ...("saveRequest" in event ? { saveRequest: event.saveRequest } : {}),
    } as Parameters<
      GlobalUISaveNotificationController["showSaveNotification"]
    >[0]);
  }

  hide = (): void => this.notifications.hideSaveNotification();

  setInteraction = (kind: "hover" | "focus", isActive: boolean): void =>
    this.notifications.setSaveNotificationInteraction(kind, isActive);

  /** The background tells about a save that takes longer. */
  handleProcessingEvent(event: PageInteractionsEvent): void {
    if (
      event.type !== "contentProcessingRealtimeReady" &&
      event.type !== "contentProcessingRealtimeChanged"
    ) {
      return;
    }
    // Without it, the shell follows no save.
    if (!this.processing) return;
    this.withProcessing((controller) => {
      const subscription = controller.getContentProcessingSubscription(
        event.subscriptionId,
      );
      if (subscription?.jobId === event.jobId) {
        void controller.refreshContentProcessingStatus(subscription);
      }
    });
  }

  /** Ends the work here. Returns what shows the message in the full UI. */
  handOver(): SaveEvent[] {
    const events = this.getEventsForFullRuntime();
    // The timer that takes a closing message away ends here too.
    if (this.deps.getState().saveNotification?.closing) {
      this.deps.setState({ saveNotification: undefined });
    }
    this.cleanUp();
    return events;
  }

  private getEventsForFullRuntime(): SaveEvent[] {
    const { saveNotification } = this.deps.getState();
    if (!saveNotification || saveNotification.closing) return [];
    if (saveNotification.type === "lowCredits") return [];
    if (saveNotification.type === "highlightTooltip") {
      const { status, type } = saveNotification;
      return [{ type: "showSaveNotification", notificationType: type, status }];
    }
    const { saveRequest, status, type } = saveNotification;
    const current: SaveEvent = {
      type: "showSaveNotification",
      notificationType: type,
      status,
      saveRequest,
    };
    // The full UI takes a result only for a save that it saw start.
    return status === "saving" || !saveRequest
      ? [current]
      : [{ ...current, status: "saving" }, current];
  }

  cleanUp(): void {
    this.notifications.cleanUp();
    const { processing } = this;
    this.processing = null;
    if (!processing) return;
    void runBoundaryEffect(
      processing.pipe(
        Effect.map((controller) => controller.cleanUp()),
        // The caller that started the load reports its failure.
        Effect.ignore,
      ),
    );
  }
}
