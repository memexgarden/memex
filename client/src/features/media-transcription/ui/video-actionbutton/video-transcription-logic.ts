import { Cause, Effect } from "effect";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { Logic } from "@app/common/features/core/logic/logic";
import { runTask } from "@app/common/features/core/logic/logic-task";
import type { CSContextType } from "@/features/core/live/content-script/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { mapSharedContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import {
  findSocialPageVideos,
  getSocialVideoPostTypeForUrl,
  isSocialVideoPostUrl,
  isTranscribedSocialVideoPostType,
  pickActiveVideo,
  resolveSocialPostUrlForVideo,
} from "@/features/social-media/utils/social-post-video";
import {
  getSocialVideoPostTypeForHost,
  type SocialVideoPostType,
} from "@/features/social-media/utils/social-video-host";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
  StandingSiteButtons,
} from "@/features/core/live/site-buttons/types";
import { requestSidebarPreload } from "@/features/core/live/ui/sidebar-preload-intent";
import { waitForAccount } from "@/features/core/utils/wait-for-account";
import { getActionFailureMessage } from "@/features/web-extension-api/utils/invalidated-extension-message";
import { buildVideoTimestampSelector } from "@/features/core/utils/video-timestamp-note";
import {
  videoActionButtons,
  type VideoActionRequest,
} from "./video-action-buttons";
import { setVideoOverlayShown } from "./video-overlay-button";

const attempt = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (error) => error });

type SelectorReferenceRouting = "new-note" | "last-active-editor";

export interface VideoTranscriptionLogicDependencies extends Pick<
  CSContextType,
  "events" | "services" | "bgModules" | "globalLogic"
> {
  /** The buttons that the standby put on the page before the app. */
  siteButtons?: StandingSiteButtons;
}

/**
 * Answers the buttons that `video-action-buttons.ts` adds to post videos: a
 * press opens the shared video action menu, and this runs its actions.
 */
export class VideoTranscriptionLogic extends Logic<
  VideoTranscriptionLogicDependencies,
  Record<string, never>
> {
  /** The menu belongs to this press, also when the page changes under it. */
  private press: VideoActionRequest | null = null;
  private readonly videoAction = new LatestRequest(() => this.signal);

  constructor(deps: VideoTranscriptionLogicDependencies) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize() {
    if (!getSocialVideoPostTypeForHost(window.location.hostname)) return;
    this.listen(this.deps.events, this.handleEvent);
    this.registerCleanup(
      connectSiteButtons(videoActionButtons, {
        document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
    );
  }

  private readonly host: SiteButtonsHost<VideoActionRequest> = {
    prepare: () => requestSidebarPreload(this.deps.events),
    use: (request, onChange) => this.openMenu(request, onChange),
    // No button of a video opens a tab.
    openTab: () => {},
  };

  private openMenu(
    request: VideoActionRequest,
    onChange: SitePressListener = () => {},
  ): void {
    // The button uses its object again for the next press.
    this.press = { ...request };
    this.deps.events.emitDetached({
      type: "videoActionMenuRequested",
      targetElement: request.targetElement,
      video: request.video,
      startTime: request.startTime,
      placement: "bottom-end",
      canShowTranscript: isTranscribedSocialVideoPostType(
        getSocialVideoPostTypeForHost(window.location.hostname) ?? undefined,
      ),
    });
    onChange("done");
  }

  private handleEvent = (event: ExtUIEvent) => {
    if (event.type === "videoActionRequested") {
      const { press } = this;
      if (press?.targetElement !== event.targetElement) return;
      setVideoOverlayShown(press.targetElement, false);
      if (event.action === "ask") {
        void this.ask(press.postUrl, event.shiftKey === true);
      } else if (event.action === "transcript") {
        this.showTranscript(press.postUrl);
      } else if (event.startTime != null) {
        void this.addTimestampNote(press.postUrl, event.startTime, "new-note");
      }
      return;
    }

    if (event.type === "videoTimestampReferenceRequested") {
      const pageUrl = window.location.href;
      const active = isSocialVideoPostUrl(pageUrl)
        ? pickActiveVideo(findSocialPageVideos(document))
        : null;
      if (!active || !Number.isFinite(active.video.currentTime)) {
        this.showError(
          "Could not find a video on this page. Open a video and try again.",
        );
        return;
      }
      void this.addTimestampNote(
        resolveSocialPostUrlForVideo({ anchor: active.anchor, pageUrl }),
        active.video.currentTime,
        event.routing,
      );
    }
  };

  private showTranscript(url: string | null) {
    if (!url) {
      this.showError(
        "Could not find the post for this video. Open the post and try again.",
      );
      return;
    }
    this.deps.events.emitDetached({
      type: "sidebarOpen",
      route: "transcript",
      mode: "sidebar",
      forceOpen: true,
      readerContent: { type: "social-video-transcript", sourceUrl: url },
    });
  }

  /**
   * Finds the saved post of a video, or makes an unsaved one. It is null when
   * the account changed, because the answer belongs to the previous account.
   */
  private resolvePostEntity(
    url: string | null,
    signal: AbortSignal,
  ): Effect.Effect<ContentEntity | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (signal.aborted) return null;
      const type = getSocialVideoPostTypeForUrl(url);
      if (!url || !type) {
        this.showError(
          "Could not find the post for this video. Open the post and try again.",
        );
        return null;
      }
      const { externalId, normalizedUrl } = yield* attempt(() => ({
        externalId: getContentIdForUrl(url),
        normalizedUrl: normalizeUrl(url),
      }));
      if (signal.aborted) return null;
      const { globalLogic } = this.deps;
      const userId = globalLogic.state.user?.id;
      const { page } = yield* Effect.tryPromise({
        try: () =>
          this.deps.bgModules.pageInteractions.getContentInfoByExternalId({
            externalId,
            normalizedUrl,
          }),
        catch: (error) => error,
      });
      if (signal.aborted) return null;
      if (globalLogic.state.user?.id !== userId) return null;

      let entity: ContentEntity;
      if (page?.type === type) {
        entity = { ...page, unsaved: false };
      } else {
        const now = Date.now();
        const id = yield* Effect.tryPromise({
          try: () => mapSharedContentIdDeterministic({ type, externalId }),
          catch: (error) => error,
        });
        if (signal.aborted) return null;
        if (globalLogic.state.user?.id !== userId) return null;
        // The server fills in the remaining fields when a note or chat
        // saves a reference to this post.
        const provisional: Pick<
          ContentEntity,
          | "id"
          | "external_id"
          | "type"
          | "url"
          | "tag_ids"
          | "created_at"
          | "updated_at"
          | "unsaved"
        > & { type: SocialVideoPostType } = {
          id,
          external_id: externalId,
          type,
          url,
          tag_ids: [],
          created_at: now,
          updated_at: now,
          unsaved: true,
        };
        entity = provisional as Extract<
          ContentEntity,
          { type: SocialVideoPostType }
        >;
      }
      yield* attempt(() => {
        globalLogic.addContentEntitiesToCache([entity]);
        this.deps.events.emitDetached({ type: "entityCreated", entity });
      });
      return entity;
    });
  }

  /** Runs an action of the video menu. A newer action replaces it. */
  private async runVideoAction({
    name,
    failureMessage,
    action,
  }: {
    name: string;
    failureMessage: string;
    action: (signal: AbortSignal) => Effect.Effect<void, unknown>;
  }): Promise<void> {
    const signal = this.videoAction.start();
    await runTask({
      name,
      signal,
      deps: this.deps,
      task: () =>
        waitForAccount(this.deps.globalLogic).pipe(
          Effect.andThen((userId) =>
            action(signal).pipe(
              Effect.tapCause((cause) =>
                Effect.sync(() => {
                  if (signal.aborted || Cause.hasInterruptsOnly(cause)) return;
                  this.deps.bgModules.errorHandling.events.emitDetached({
                    type: "captureError",
                    error: Cause.squash(cause),
                    options: {
                      context: `video-transcription:${name}`,
                      errorClass: "red",
                    },
                  });
                  if (this.deps.globalLogic.state.user?.id !== userId) return;
                  this.showError(
                    getActionFailureMessage(
                      this.deps.services.webExtension,
                      failureMessage,
                    ),
                  );
                }),
              ),
            ),
          ),
        ),
    });
  }

  private ask(postUrl: string | null, shiftKey: boolean) {
    return this.runVideoAction({
      name: "ask",
      failureMessage: "Could not open the video in the chat. Try again.",
      action: (signal) => this.askEffect({ postUrl, shiftKey, signal }),
    });
  }

  private askEffect({
    postUrl,
    shiftKey,
    signal,
  }: {
    postUrl: string | null;
    shiftKey: boolean;
    signal: AbortSignal;
  }): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const entity = yield* this.resolvePostEntity(postUrl, signal);
      if (signal.aborted || !entity) return;
      this.deps.events.emitDetached({
        type: "sidebarOpen",
        tab: "summarize",
        initEditor: {
          "memex-reference": {
            contentId: entity.id,
          },
        },
        instantExecute: !shiftKey,
      });
    });
  }

  private addTimestampNote(
    postUrl: string | null,
    startTime: number,
    routing: SelectorReferenceRouting,
  ) {
    return this.runVideoAction({
      name: "addTimestampNote",
      failureMessage: "Could not add the video timestamp. Try again.",
      action: (signal) =>
        this.addTimestampNoteEffect({ postUrl, startTime, routing, signal }),
    });
  }

  private addTimestampNoteEffect({
    postUrl,
    startTime,
    routing,
    signal,
  }: {
    postUrl: string | null;
    startTime: number;
    routing: SelectorReferenceRouting;
    signal: AbortSignal;
  }): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { globalLogic } = this.deps;
      const userId = globalLogic.state.user?.id;
      if (!userId) {
        this.showError("Sign in to Memex, then add the timestamp.");
        return;
      }
      const entity = yield* this.resolvePostEntity(postUrl, signal);
      if (signal.aborted || !entity) return;
      const selector = yield* Effect.tryPromise({
        try: () =>
          buildVideoTimestampSelector({
            target: entity,
            externalId: entity.external_id ?? entity.id,
            startTime,
            color:
              globalLogic.plugins.settings.state.settings?.highlightColors
                .localConfig.defaultColor ?? 1,
          }),
        catch: (error) => error,
      });
      if (signal.aborted || globalLogic.state.user?.id !== userId) return;
      yield* attempt(() => {
        globalLogic.addContentEntitiesToCache([selector]);
        this.deps.events.emitDetached({
          type: "sidebarOpen",
          tab: "notes",
          selectorReferenceRouting: routing,
          initEditor: {
            "memex-reference": {
              contentId: selector.id,
            },
          },
        });
      });
    });
  }

  private showError(message: string) {
    this.deps.events.emitDetached({
      type: "showError",
      errorCategory: "red",
      message,
    });
  }
}
