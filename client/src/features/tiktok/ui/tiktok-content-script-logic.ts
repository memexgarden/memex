import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { TikTokSaveType } from "@app/common/features/content-tags/types";
import { hydrateUserSettingsFromStorage } from "@app/common/features/core/utils/settings/user-settings-serialization";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
} from "@/features/core/live/site-buttons/types";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import type {
  ExtUIEvent,
  FeedSaveNotificationRequest,
} from "@/features/core/live/ui/types";
import {
  failedFeedSaveRequest,
  reportFeedSaveFailureEffect,
} from "@/features/social-media/utils/report-feed-save-failure";
import { tiktokButtons, type TikTokSaveRequest } from "./tiktok-buttons";

/** Saves the videos that the person chose with `tiktok-buttons.ts`. */
export class TikTokContentScriptLogic extends Logic<
  ContentScriptServicesDeps,
  Record<string, never>
> {
  private uiEvents?: EventEmitter<ExtUIEvent>;
  /** A press from before the app can run before the app gives its events. */
  private readonly earlyEvents: ExtUIEvent[] = [];
  private pendingSaves = new Set<string>();

  constructor(deps: ContentScriptServicesDeps) {
    super({ deps, initialState: {} });
  }

  attachEvents(events: EventEmitter<ExtUIEvent>): void {
    this.uiEvents = events;
    for (const event of this.earlyEvents.splice(0)) events.emitDetached(event);
  }

  protected override async onInitialize(): Promise<void> {
    this.registerCleanup(
      connectSiteButtons(tiktokButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
    );
  }

  private readonly host: SiteButtonsHost<TikTokSaveRequest> = {
    // This Logic is all that a save needs.
    prepare: () => {},
    use: (request, onChange) => this.save(request, onChange),
    // No button on TikTok opens a page of Memex.
    openTab: () => {},
  };

  private save(
    request: TikTokSaveRequest,
    onChange: SitePressListener = () => {},
  ): void {
    const { source, videoUrl } = request;
    const saveKey = `${source === "feed" ? request.saveType : source}:${videoUrl}`;
    if (videoUrl && this.pendingSaves.has(saveKey)) {
      onChange("running");
      return;
    }
    if (videoUrl) this.pendingSaves.add(saveKey);
    void runBoundaryEffect(
      (source === "feed"
        ? this.saveFeedVideoEffect(videoUrl, request.saveType)
        : this.saveMenuVideoEffect(videoUrl, onChange)
      ).pipe(
        Effect.ensuring(Effect.sync(() => this.pendingSaves.delete(saveKey))),
      ),
    );
  }

  private showSave(
    status: "saving" | "success" | "error",
    saveRequest: FeedSaveNotificationRequest | undefined,
  ): void {
    this.tellUi({
      type: "showSaveNotification",
      notificationType: "tiktok",
      status,
      saveRequest,
    });
  }

  /** The app can still load, and it gets the event as soon as it can show it. */
  private readonly tellUi = (event: ExtUIEvent): void => {
    if (this.uiEvents) this.uiEvents.emitDetached(event);
    else this.earlyEvents.push(event);
  };

  /** The save and its result finish also after the script stops. */
  private saveFeedVideoEffect(
    videoUrl: string | null,
    saveType: TikTokSaveType,
  ): Effect.Effect<void> {
    let saveRequest: { id: string; url: string } | undefined;
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const account = yield* this.deps.readSaveAccount();
        const storedSettings = yield* Effect.tryPromise({
          try: () => this.deps.bgModules.settings.getSettingsForSettingsRoute(),
          catch: (error) => error,
        });
        const settings = yield* Effect.try({
          try: () => hydrateUserSettingsFromStorage(storedSettings),
          catch: (error) => error,
        });
        if (
          !settings.tiktokIntegration.config.enabledSaveTypes.includes(saveType)
        ) {
          return;
        }
        yield* account.requireSame();

        if (!videoUrl) {
          return yield* Effect.fail(
            new Error("Could not find TikTok video URL from feed card"),
          );
        }

        const pendingRequest = { id: generateUUID(), url: videoUrl };
        saveRequest = pendingRequest;
        this.showSave("saving", pendingRequest);
        const receipt = yield* Effect.tryPromise({
          try: () =>
            this.deps.bgModules.pageInteractions.saveTikTokFromFeed({
              url: videoUrl,
              saveType,
              expectedUserId: account.userId,
            }),
          catch: (error) => error,
        });
        this.showSave("success", {
          ...pendingRequest,
          processingRequestId: receipt.processingRequestId,
        });
        // A slow onboarding update must not hold back the next save.
        yield* Effect.forkDetach(
          trackTikTokOnboardingSaveEffect({ videoUrl, deps: this.deps }),
        );
      }).pipe(
        Effect.catch((error) => {
          // The next account does not see a failure of this one.
          if (saveRequest || !isAccountChangedError(error)) {
            this.showSave("error", failedFeedSaveRequest(saveRequest, error));
          }
          return this.reportSaveFailureEffect(error, "tiktok-feed-save");
        }),
      ),
    );
  }

  /** The save and its result finish also after the script stops. */
  private saveMenuVideoEffect(
    videoUrl: string | null,
    onChange: SitePressListener,
  ): Effect.Effect<void> {
    if (!videoUrl) {
      return this.reportSaveFailureEffect(
        new Error("Could not find TikTok video URL from context menu"),
        "tiktok-context-menu-save",
      );
    }
    const saveRequest = { id: generateUUID(), url: videoUrl };
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        onChange("running");
        const { userId } = yield* this.deps.readSaveAccount();
        this.showSave("saving", saveRequest);
        const receipt = yield* Effect.tryPromise({
          try: () =>
            this.deps.bgModules.pageInteractions.saveContentEntity({
              data: { url: videoUrl },
              responseMode: "receipt",
              expectedUserId: userId,
            }),
          catch: (error) => error,
        });
        onChange("done");
        this.showSave("success", {
          ...saveRequest,
          processingRequestId: receipt.processingRequestId,
        });
        // A slow onboarding update must not hold back the next save.
        yield* Effect.forkDetach(
          trackTikTokOnboardingSaveEffect({ videoUrl, deps: this.deps }),
        );
      }).pipe(
        Effect.catch((error) => {
          this.showSave("error", failedFeedSaveRequest(saveRequest, error));
          onChange("failed");
          return this.reportSaveFailureEffect(
            error,
            "tiktok-context-menu-save",
          );
        }),
      ),
    );
  }

  private reportSaveFailureEffect(
    error: unknown,
    source: string,
  ): Effect.Effect<void> {
    return reportFeedSaveFailureEffect({
      error,
      context: `cs-${source}`,
      upgrade: { source },
      deps: this.deps,
      uiEvents: { emitDetached: this.tellUi },
    });
  }
}

/** The onboarding write and its failure report finish also after the script stops. */
function trackTikTokOnboardingSaveEffect({
  videoUrl,
  deps,
}: {
  videoUrl: string;
  deps: Pick<ContentScriptServicesDeps, "bgModules">;
}): Effect.Effect<void> {
  return Effect.uninterruptible(
    Effect.tryPromise({
      try: () =>
        deps.bgModules.onboarding.trackAction({
          action: "save-page",
          url: videoUrl,
        }),
      catch: (error) => error,
    }).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.sync(() =>
          deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "tiktok-onboarding-save",
              errorClass: "yellow",
            },
          }),
        ),
      ),
    ),
  );
}
