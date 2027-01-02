import { Effect } from "effect";
import { requestToast } from "@/features/core/ui/components/responsive-toast-provider/toast-requests";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type { SiteButtonsHost } from "@/features/core/live/site-buttons/types";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { isInstagramPage } from "../utils/content-script-host";
import {
  instagramButtons,
  type InstagramSaveRequest,
} from "./instagram-buttons";
import {
  createInstagramVideoButtons,
  type InstagramMutedRequest,
  type ReadMutedPreference,
} from "./instagram-video-buttons";

export interface InstagramContentScriptInteractionEvent {
  type: "interaction";
  interaction: InstagramSaveRequest;
  /**
   * Reads the account that pressed, for a press from before the listener. The
   * event comes later, when another account can be there.
   */
  readOwner?: Effect.Effect<string | undefined, unknown>;
}

/** Answers what the person presses on Instagram and on its videos. */
export class InstagramContentScriptLogic extends Logic<
  ContentScriptServicesDeps,
  Record<string, never>,
  InstagramContentScriptInteractionEvent
> {
  private hasSaveListener = false;
  /** Presses from before that listener. */
  private waiting: InstagramContentScriptInteractionEvent[] = [];
  private lastMutedSave: Promise<void> = Promise.resolve();

  constructor(deps: ContentScriptServicesDeps) {
    super({ deps, initialState: {} });
  }

  protected override async onInitialize(): Promise<void> {
    if (!isInstagramPage(window.location)) return;
    const { document, siteButtons: standing } = this.deps;
    // A stop also removes the listeners of `events`.
    this.registerCleanup(() => (this.hasSaveListener = false));
    this.registerCleanup(
      connectSiteButtons(instagramButtons, {
        document,
        host: this.saveHost,
        standing,
      }),
    );
    this.registerCleanup(
      connectSiteButtons(createInstagramVideoButtons(this.readMuted), {
        document,
        host: this.videoHost,
        standing,
      }),
    );
  }

  /** The owner of the saves listens to `events` now. */
  handleSaveListenerReady(): void {
    this.hasSaveListener = true;
    const waiting = this.waiting;
    this.waiting = [];
    for (const event of waiting) this.events.emitDetached(event);
  }

  private readonly saveHost: SiteButtonsHost<InstagramSaveRequest> = {
    prepare: () => {},
    use: (interaction) => {
      if (this.signal.aborted) return;
      // Without a standby no press is older than this Logic, and the page
      // helper of the phone never has a listener for the saves.
      if (this.hasSaveListener || !this.deps.siteButtons) {
        this.events.emitDetached({ type: "interaction", interaction });
        return;
      }
      const owner = runBoundaryEffect(Effect.exit(this.deps.readSaveAccount()));
      this.waiting.push({
        type: "interaction",
        interaction,
        readOwner: Effect.flatten(Effect.promise(() => owner)).pipe(
          Effect.map(({ userId }) => userId),
        ),
      });
    },
    openTab: () => {},
  };

  private readonly videoHost: SiteButtonsHost<InstagramMutedRequest> = {
    prepare: () => {},
    use: ({ muted }, onChange) => {
      onChange?.("running");
      const previous = this.lastMutedSave;
      // In the order of the presses, and also after a stop.
      this.lastMutedSave = runBoundaryEffect(
        Effect.promise(() => previous).pipe(
          Effect.andThen(this.saveMutedEffect(muted)),
          Effect.map((isSaved) => onChange?.(isSaved ? "done" : "failed")),
          Effect.uninterruptible,
        ),
      );
    },
    openTab: () => {},
  };

  private saveMutedEffect(muted: boolean): Effect.Effect<boolean> {
    return Effect.tryPromise({
      try: () => this.deps.bgModules.instagram.setVideoMutedPreference(muted),
      catch: (error) => error,
    }).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.sync(() => {
          this.report(error, "instagram:save-video-muted-preference");
          requestToast({
            title: "Could not save your Instagram mute preference",
            type: "error",
          });
          return false;
        }),
      ),
    );
  }

  private readonly readMuted: ReadMutedPreference = (onRead) => {
    void runBoundaryEffect(
      Effect.tryPromise({
        try: () => this.deps.bgModules.instagram.getVideoMutedPreference(),
        catch: (error) => error,
      }).pipe(
        Effect.map(onRead),
        Effect.catch((error) =>
          Effect.sync(() =>
            this.report(error, "instagram:read-video-muted-preference"),
          ),
        ),
      ),
    );
  };

  private report(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  }
}
