import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { TaskState } from "@app/common/features/core/logic/logic";
import { runTask } from "@app/common/features/core/logic/logic-task";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { buildVideoTimestampSelector } from "@/features/core/utils/video-timestamp-note";
import { isExpectedLoggedOutLoadError } from "@/features/core/utils/is-expected-logged-out-load-error";
import type { WebExtensionServiceInterface } from "@/features/web-extension-api/types";
import { getActionFailureMessage } from "@/features/web-extension-api/utils/invalidated-extension-message";
import { pickActiveVideo } from "@/features/social-media/utils/social-post-video";
import { requestSidebarPreload } from "@/features/core/live/ui/sidebar-preload-intent";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
} from "@/features/core/live/site-buttons/types";
import { isXVideoSummaryHost } from "../utils/content-script-host";
import type {
  TwitterVideoSummaryAssetServiceInterface,
  VideoSummaryGlobalReader,
} from "../types";
import {
  findButtonForVideo,
  SUMMARY_BUTTON_CLASS,
} from "../utils/summary-button-search";
import { resolveTweetUrlForButton } from "../utils/tweet-status-url";
import { resolveTweetEntityEffect } from "@/features/social-media/utils/tweet-entity";
import { withRpcSignal } from "@/features/web-extension-rpc/utils/with-rpc-signal";
import { forceSvgWhite } from "../utils/memex-logo-svg";
import { trackSummaryStartEffect } from "../utils/track-summary-start";
import { xVideoButtons, type XVideoRequest } from "./x-video-buttons";

const POST_NOT_FOUND_MESSAGE =
  "Could not find the X post for this video. Open the post and try again.";

type SelectorReferenceRouting = "new-note" | "last-active-editor";

type XVideoSummaryContentScriptLogicDeps = ContentScriptServicesDeps & {
  assetService: TwitterVideoSummaryAssetServiceInterface;
  services: { webExtension: WebExtensionServiceInterface };
};

interface XVideoSummaryContentScriptState {
  loadLogoState: TaskState;
  loadLogoError: string | null;
}

/** Answers the buttons that `x-video-buttons.ts` adds to the videos. */
export class XVideoSummaryContentScriptLogic extends Logic<
  XVideoSummaryContentScriptLogicDeps,
  XVideoSummaryContentScriptState
> {
  /** Presses from before the app gave its events. */
  private readonly earlyPresses = new Map<XVideoRequest, SitePressListener>();
  /** The pointer rested on a button before the app gave its events. */
  private isPersonNear = false;
  private memexLogoUrl: string;
  private uiEvents?: EventEmitter<ExtUIEvent>;
  private errorListener?: AbortSignal;
  private pendingLogoError = false;
  private globalReader?: VideoSummaryGlobalReader;
  private logo: SVGSVGElement | null = null;
  private logoLoad: Promise<void> | null = null;
  private unsubscribeEvents: (() => void) | null = null;

  constructor(deps: XVideoSummaryContentScriptLogicDeps) {
    super({
      deps,
      initialState: { loadLogoState: "pristine", loadLogoError: null },
    });
    this.memexLogoUrl = this.deps.webExtAPIs.runtime.getURL(
      ICON_EXT_PATH_REGISTRY.memexLogoSolid ?? "",
    );
  }

  attachEvents(
    events: EventEmitter<ExtUIEvent>,
    globalReader: VideoSummaryGlobalReader,
  ): void {
    this.uiEvents = events;
    this.globalReader = globalReader;
    this.listenToUiEvents();
    this.showPendingLogoError();
    if (this.isPersonNear || this.earlyPresses.size > 0) {
      requestSidebarPreload(events);
    }
    this.isPersonNear = false;
    for (const [press, onChange] of this.earlyPresses) {
      this.answerPress(press, onChange);
    }
    this.earlyPresses.clear();
  }

  onErrorListenerReady = (signal: AbortSignal): void => {
    this.errorListener = signal;
    this.showPendingLogoError();
  };

  private showPendingLogoError(): void {
    if (!this.errorListener || this.errorListener.aborted) return;
    if (!this.pendingLogoError || !this.uiEvents || this.signal.aborted) return;
    this.pendingLogoError = false;
    this.uiEvents.emitDetached({
      type: "showError",
      errorCategory: "red",
      message: "Could not load the Memex video button logo.",
    });
  }

  private listenToUiEvents(): void {
    this.unsubscribeEvents?.();
    if (!this.uiEvents) {
      return;
    }

    this.unsubscribeEvents = this.listen(this.uiEvents, (event) => {
      if (event.type === "videoActionRequested") {
        if (
          !(event.targetElement instanceof HTMLButtonElement) ||
          !event.targetElement.classList.contains(SUMMARY_BUTTON_CLASS)
        ) {
          return;
        }
        if (event.action === "ask") {
          const button = event.targetElement;
          const article = button.closest("article");
          this.openSummary(
            {
              article,
              tweetUrl:
                article && resolveTweetUrlForButton({ article, button }),
            },
            { asReference: event.shiftKey === true },
          );
          return;
        }
        if (event.action === "transcript") {
          this.showTranscript(event.targetElement);
          return;
        }
        if (event.startTime != null) {
          this.addTimestampNote({
            button: event.targetElement,
            startTime: event.startTime,
            routing: "new-note",
          });
        }
        return;
      }
      if (
        event.type === "videoTimestampReferenceRequested" &&
        this.shouldRun()
      ) {
        this.addTimestampNoteForActiveVideo(event.routing);
      }
    });
  }

  protected override async onInitialize(): Promise<void> {
    this.logo = null;
    this.logoLoad = null;
    this.registerCleanup(() => {
      this.pendingLogoError = false;
      this.earlyPresses.clear();
      this.isPersonNear = false;
    });
    this.listenToUiEvents();
    if (!this.shouldRun()) {
      return;
    }

    // The abort takes the buttons away at once, before later page changes.
    this.signal.addEventListener(
      "abort",
      connectSiteButtons(xVideoButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
      { once: true },
    );
    this.showLogoOnButtons();
  }

  private readonly host: SiteButtonsHost<XVideoRequest> = {
    prepare: () => {
      if (this.uiEvents) requestSidebarPreload(this.uiEvents);
      else this.isPersonNear = true;
    },
    use: (press, onChange = () => {}) => this.answerPress(press, onChange),
    // No button on X opens a page of Memex.
    openTab: () => {},
  };

  private shouldRun(): boolean {
    return isXVideoSummaryHost(window.location);
  }

  /** The buttons bring the logo as an image, which can stay. */
  private showLogoOnButtons(): void {
    const { document } = this.deps;
    const showLogo = (button: Element) => {
      const image = button.querySelector("img");
      if (image) void this.replaceFallbackIconWithSvg(image);
    };
    document.querySelectorAll(`.${SUMMARY_BUTTON_CLASS}`).forEach(showLogo);
    const observer = new MutationObserver((mutations) => {
      for (const { addedNodes } of mutations) {
        for (const node of addedNodes) {
          if (
            node instanceof HTMLButtonElement &&
            node.classList.contains(SUMMARY_BUTTON_CLASS)
          ) {
            showLogo(node);
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    this.signal.addEventListener("abort", () => observer.disconnect(), {
      once: true,
    });
  }

  private answerPress(press: XVideoRequest, onChange: SitePressListener): void {
    const { uiEvents } = this;
    if (!uiEvents) {
      this.earlyPresses.set(press, onChange);
      onChange("running");
      return;
    }
    onChange("done");
    const { button, isShiftPress, startTime, video } = press;
    if (isShiftPress) {
      this.openSummary(press, { asReference: true });
      return;
    }
    // X can draw the controls of the video again while the app loads.
    const targetElement = button.isConnected
      ? button
      : ((video && findButtonForVideo(video)) ?? button);
    uiEvents.emitDetached({
      type: "videoActionMenuRequested",
      targetElement,
      video,
      startTime,
    });
  }

  private postLookup = {
    lookupFor: (signal: AbortSignal) =>
      withRpcSignal(this.deps.bgModules.pageInteractions, signal),
  };

  private showTranscript(button: HTMLButtonElement): void {
    const article = button.closest("article");
    const tweetUrl = article
      ? resolveTweetUrlForButton({ article, button })
      : null;
    if (!tweetUrl) {
      this.uiEvents?.emit({
        type: "showError",
        errorCategory: "red",
        message: POST_NOT_FOUND_MESSAGE,
      });
      return;
    }
    this.uiEvents?.emit({
      type: "sidebarOpen",
      route: "transcript",
      mode: "sidebar",
      forceOpen: true,
      readerContent: {
        type: "twitter-video-transcript",
        sourceUrl: tweetUrl,
      },
    });
  }

  private addTimestampNoteForActiveVideo(
    routing: SelectorReferenceRouting,
  ): void {
    const video =
      pickActiveVideo(
        Array.from(
          this.deps.document.querySelectorAll<HTMLVideoElement>("video"),
        ).map((candidate) => ({ video: candidate })),
      )?.video ?? null;
    const button = video ? findButtonForVideo(video) : null;
    if (!video || !button || !Number.isFinite(video.currentTime)) {
      this.uiEvents?.emit({
        type: "showError",
        errorCategory: "red",
        message:
          "Could not find an X video on this page. Open a video and try again.",
      });
      return;
    }

    this.addTimestampNote({
      button,
      startTime: video.currentTime,
      routing,
    });
  }

  private addTimestampNote(params: {
    button: HTMLButtonElement;
    startTime: number;
    routing: SelectorReferenceRouting;
  }): void {
    const { uiEvents } = this;
    if (!uiEvents) {
      return;
    }
    // A script that stops during the lookup opens no sidebar.
    void runTask({
      name: "addTimestampNote",
      deps: this.deps,
      signal: this.signal,
      task: () => this.addTimestampNoteEffect(params, uiEvents),
    });
  }

  private addTimestampNoteEffect(
    params: {
      button: HTMLButtonElement;
      startTime: number;
      routing: SelectorReferenceRouting;
    },
    uiEvents: EventEmitter<ExtUIEvent>,
  ): Effect.Effect<void> {
    const { signal } = this;
    // A missing sign-in is for the person to correct, so it is not reported.
    const showLoggedOut = () =>
      uiEvents.emitDetached({
        type: "showError",
        errorCategory: "red",
        message: "Sign in to Memex, then add the timestamp.",
      });
    return Effect.gen({ self: this }, function* () {
      const article = params.button.closest("article");
      const tweetUrl = yield* Effect.try({
        try: () =>
          article &&
          resolveTweetUrlForButton({ article, button: params.button }),
        catch: (error) => error,
      });
      if (!article || !tweetUrl) {
        uiEvents.emitDetached({
          type: "showError",
          errorCategory: "red",
          message: POST_NOT_FOUND_MESSAGE,
        });
        return;
      }

      const { globalReader } = this;
      if (!globalReader?.getUserId()) {
        showLoggedOut();
        return;
      }
      if (globalReader.isPageHelper) {
        uiEvents.emitDetached({
          type: "sidebarOpen",
          tab: "notes",
          selectorReferenceRouting: params.routing,
          postReference: { url: tweetUrl, startTime: params.startTime },
        });
        return;
      }

      const tweetEntity = yield* resolveTweetEntityEffect(this.postLookup, {
        article,
        tweetUrl,
      });
      const selector = yield* Effect.tryPromise({
        try: () =>
          buildVideoTimestampSelector({
            target: tweetEntity,
            externalId: tweetEntity.external_id ?? getContentIdForUrl(tweetUrl),
            startTime: params.startTime,
            color: globalReader.getHighlightColor() ?? 1,
          }),
        catch: (error) => error,
      });

      globalReader.cacheEntities([tweetEntity, selector]);
      uiEvents.emitDetached({ type: "entityCreated", entity: tweetEntity });
      uiEvents.emitDetached({
        type: "sidebarOpen",
        tab: "notes",
        selectorReferenceRouting: params.routing,
        initEditor: {
          "memex-reference": {
            contentId: selector.id,
          },
        },
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          if (isExpectedLoggedOutLoadError(error)) {
            showLoggedOut();
            return;
          }
          this.deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "twitter-video-summary:add-timestamp-note",
              errorClass: "red",
            },
          });
          uiEvents.emitDetached({
            type: "showError",
            errorCategory: "red",
            message: getActionFailureMessage(
              this.deps.services.webExtension,
              "Could not add the video timestamp. Try again.",
            ),
          });
        }),
      ),
    );
  }

  private openSummary(
    { article, tweetUrl }: Pick<XVideoRequest, "article" | "tweetUrl">,
    { asReference }: { asReference: boolean },
  ): void {
    const { uiEvents } = this;
    if (!uiEvents) {
      return;
    }

    if (!article || !tweetUrl) {
      uiEvents.emitDetached({
        type: "showError",
        errorCategory: "red",
        message: POST_NOT_FOUND_MESSAGE,
      });
      return;
    }
    if (this.globalReader?.isPageHelper) {
      uiEvents.emitDetached({
        type: "sidebarOpen",
        tab: "summarize",
        postReference: { url: tweetUrl },
      });
      return;
    }

    void runTask({
      name: "openSummary",
      deps: this.deps,
      signal: this.signal,
      task: () =>
        this.openSummaryEffect({
          article,
          tweetUrl,
          uiEvents,
          asReference,
        }),
    });
  }

  private openSummaryEffect({
    article,
    tweetUrl,
    uiEvents,
    asReference,
  }: {
    article: Element;
    tweetUrl: string;
    uiEvents: EventEmitter<ExtUIEvent>;
    asReference: boolean;
  }): Effect.Effect<void> {
    const { signal } = this;
    return Effect.gen({ self: this }, function* () {
      const entity = yield* resolveTweetEntityEffect(this.postLookup, {
        article,
        tweetUrl,
      });
      this.globalReader?.cacheEntities([entity]);
      uiEvents.emitDetached({ type: "entityCreated", entity });
      uiEvents.emitDetached({
        type: "sidebarOpen",
        tab: "summarize",
        selectorReferenceRouting: asReference
          ? "last-active-editor"
          : undefined,
        initEditor: {
          "memex-reference": {
            contentId: entity.id,
          },
        },
        instantExecute: !asReference,
      });

      if (!asReference) {
        yield* trackSummaryStartEffect({ tweetUrl, deps: this.deps });
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          this.deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "twitter-video-summary:resolve-tweet-entity",
              errorClass: "red",
            },
          });
          uiEvents.emitDetached({
            type: "showError",
            errorCategory: "red",
            message: getActionFailureMessage(
              this.deps.services.webExtension,
              "Could not load the X post for this video. Try again.",
            ),
          });
        }),
      ),
    );
  }

  private async replaceFallbackIconWithSvg(
    fallbackIcon: HTMLImageElement,
  ): Promise<void> {
    const { signal } = this;
    this.logoLoad ??= this.executeTask("loadLogo", () => this.loadLogoEffect());
    await this.logoLoad;
    if (signal.aborted || !this.logo || !fallbackIcon.isConnected) {
      return;
    }

    const svg = this.logo.cloneNode(true) as SVGSVGElement;
    svg.setAttribute("width", String(fallbackIcon.width));
    svg.setAttribute("height", String(fallbackIcon.height));
    fallbackIcon.replaceWith(svg);
  }

  private loadLogoEffect(): Effect.Effect<void, Error> {
    const { signal } = this;
    return Effect.gen({ self: this }, function* () {
      const text = yield* this.deps.assetService.fetchSvg(this.memexLogoUrl);
      const svg = new DOMParser().parseFromString(
        text,
        "image/svg+xml",
      ).documentElement;
      if (!(svg instanceof SVGSVGElement)) {
        return yield* Effect.fail(new Error("Invalid Memex logo SVG"));
      }
      forceSvgWhite(svg);
      this.logo = svg;
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          this.deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "twitter-video-summary:load-logo",
              errorClass: "yellow",
            },
          });
          this.pendingLogoError = true;
          this.showPendingLogoError();
        }),
      ),
    );
  }
}
