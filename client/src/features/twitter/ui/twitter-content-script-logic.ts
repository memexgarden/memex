import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type { SiteButtonsHost } from "@/features/core/live/site-buttons/types";
import { getTweetIdFromUrl } from "@app/common/features/social-media/utils/twitter-url";
import {
  isMemexTutorialPage,
  isMemexUrl,
} from "@/features/core/utils/memex-url-utils";
import type { TwitterSaveType } from "@app/common/features/content-tags/types";
import {
  EventEmitter,
  type EventListener,
  type Unsubscribe,
} from "@app/common/features/core/events/event-emitter";
import { Logic } from "@app/common/features/core/logic/logic";
import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import {
  parseTwitterMetadataMessage,
  TWITTER_ISOLATED_WORLD_MESSAGE_SOURCE,
  type TwitterPageTweetMetadata,
} from "../utils/network-bridge";
import {
  RETWEET_CONFIRMATION_SELECTOR,
  xInteractionsButtons,
  type XInteractionRequest,
} from "./x-interactions-buttons";

export interface TwitterContentScriptInteractionEvent {
  type: "interaction";
  /** A retweet button can open a menu instead of submitting the repost. */
  isOneClickRepost?: Promise<boolean>;
  interaction: {
    url: string;
    saveType: TwitterSaveType;
  };
  /**
   * Reads the account that clicked, for a click from before the listener. The
   * event comes later, when another account can be there.
   */
  readOwner?: Effect.Effect<string | undefined, unknown>;
}

/** Answers the clicks that `x-interactions-buttons.ts` reports. */
export class TwitterContentScriptLogic extends Logic<
  ContentScriptServicesDeps,
  Record<string, never>,
  TwitterContentScriptInteractionEvent
> {
  readonly metadataEvents = new EventEmitter<TwitterPageTweetMetadata>();
  /** Nothing saves these yet: the save starts after this Logic. */
  private readonly earlyRequests: {
    request: XInteractionRequest;
    readOwner: Effect.Effect<string | undefined, unknown>;
  }[] = [];
  private tweetMetadataById = new Map<string, TwitterPageTweetMetadata>();

  constructor(deps: ContentScriptServicesDeps) {
    super({ deps, initialState: {} });
  }

  protected override async onInitialize(): Promise<void> {
    const url = window.location.href;
    const isTwitter = isUrlOnDomain(url, ["twitter.com", "x.com"]);
    const isMemex = isMemexUrl(url) || isMemexTutorialPage(url);

    if (!isTwitter && !isMemex) {
      return;
    }

    if (isTwitter) {
      this.setupTweetMetadataBridge();
    }

    // The abort ends the clicks at once, before later changes of the page.
    this.signal.addEventListener(
      "abort",
      connectSiteButtons(xInteractionsButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
      { once: true },
    );
    this.registerCleanup(() => {
      this.earlyRequests.length = 0;
    });
  }

  private readonly host: SiteButtonsHost<XInteractionRequest> = {
    // X's own buttons do not load the app before a click.
    prepare: () => {},
    use: (request) => {
      if (this.events.size > 0) {
        this.emitInteraction(request);
        return;
      }
      const owner = runBoundaryEffect(Effect.exit(this.deps.readSaveAccount()));
      this.earlyRequests.push({
        request,
        readOwner: Effect.flatten(Effect.promise(() => owner)).pipe(
          Effect.map(({ userId }) => userId),
        ),
      });
    },
    // No button here opens a page of Memex.
    openTab: () => {},
  };

  /** Gives each click to the save, first those that waited for it. */
  answerInteractions(
    listener: EventListener<TwitterContentScriptInteractionEvent>,
  ): Unsubscribe {
    const stop = this.events.listen(listener);
    for (const { request, readOwner } of this.earlyRequests.splice(0)) {
      this.emitInteraction(request, readOwner);
    }
    return stop;
  }

  private emitInteraction(
    request: XInteractionRequest,
    readOwner?: TwitterContentScriptInteractionEvent["readOwner"],
  ): void {
    const { saveType, url } = request;
    // The run starts now: a teardown asks for the answer of this page.
    const isOneClickRepost =
      request.openedMenu === undefined
        ? undefined
        : runBoundaryEffect(this.checkRetweetMenu(request));
    if (!url) {
      void runBoundaryEffect(this.reportMissingUrlEffect(isOneClickRepost));
      return;
    }
    this.events.emitDetached({
      type: "interaction",
      isOneClickRepost,
      interaction: { url, saveType },
      readOwner,
    });
  }

  private reportMissingUrlEffect(
    isOneClickRepost: Promise<boolean> | undefined,
  ): Effect.Effect<void> {
    const { signal } = this;
    const { errorHandling } = this.deps.bgModules;
    return Effect.gen(function* () {
      if (isOneClickRepost) {
        const isSubmitted = yield* Effect.promise(() => isOneClickRepost);
        if (!isSubmitted || signal.aborted) return;
      }
      errorHandling.events.emitDetached({
        type: "captureError",
        error: new Error("Could not find tweet url"),
        options: { context: "cs-x-interaction", errorClass: "green" },
      });
    });
  }

  private checkRetweetMenu(
    request: XInteractionRequest,
  ): Effect.Effect<boolean> {
    return Effect.callback<boolean>((resume) => {
      const { signal } = this;
      const stop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", decide);
      };
      const decide = () => {
        stop();
        const submitted =
          !request.openedMenu &&
          !this.deps.document.querySelector(RETWEET_CONFIRMATION_SELECTOR);
        resume(Effect.succeed(submitted));
      };
      // X opens the menu after capture. On teardown this is the last chance
      // to check the original page before another run replaces it.
      const timer = setTimeout(decide, 0);
      signal.addEventListener("abort", decide, { once: true });
      return Effect.sync(stop);
    });
  }

  private setupTweetMetadataBridge(): void {
    const readMetadataMessage = (event: MessageEvent): void => {
      if (
        event.source !== this.deps.window ||
        event.origin !== this.deps.window.location.origin
      ) {
        return;
      }

      const message = parseTwitterMetadataMessage(event.data);
      if (!message) {
        return;
      }

      for (const tweet of message.tweets) {
        this.tweetMetadataById.set(tweet.external_id, tweet);
        this.metadataEvents.emitDetached(tweet);
      }
    };
    this.deps.window.addEventListener("message", readMetadataMessage, {
      signal: this.signal,
    });

    const tweetId = getTweetIdFromUrl(this.deps.window.location.href);
    if (tweetId) {
      this.requestTweetMetadata(tweetId);
    }
  }

  getTweetMetadata(tweetId: string): TwitterPageTweetMetadata | null {
    return this.tweetMetadataById.get(tweetId) ?? null;
  }

  requestTweetMetadata(tweetId: string): void {
    this.deps.window.postMessage(
      {
        source: TWITTER_ISOLATED_WORLD_MESSAGE_SOURCE,
        type: "request-tweet-metadata",
        tweetId,
      },
      this.deps.window.location.origin,
    );
  }

  /** The caller's interruption releases the listener and the timer. */
  waitForTweetMetadata(
    tweetId: string,
    timeoutMs = 5_000,
  ): Effect.Effect<TwitterPageTweetMetadata | null, unknown> {
    return Effect.callback((resume) => {
      const cachedMetadata = this.getTweetMetadata(tweetId);
      if (cachedMetadata) {
        resume(Effect.succeed(cachedMetadata));
        return;
      }

      const unsubscribe = this.metadataEvents.listen((metadata) => {
        if (metadata.external_id !== tweetId) {
          return;
        }
        stop();
        resume(Effect.succeed(metadata));
      });
      const timeout = setTimeout(() => {
        stop();
        resume(Effect.succeed(this.getTweetMetadata(tweetId)));
      }, timeoutMs);
      const stop = () => {
        unsubscribe();
        clearTimeout(timeout);
      };

      try {
        this.requestTweetMetadata(tweetId);
      } catch (error) {
        stop();
        resume(Effect.fail(error));
        return;
      }
      return Effect.sync(stop);
    });
  }
}
