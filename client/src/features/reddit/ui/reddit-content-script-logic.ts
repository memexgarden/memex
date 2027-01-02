import { Effect, Exit } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
} from "@/features/core/live/site-buttons/types";
import { requestSidebarPreload } from "@/features/core/live/ui/sidebar-preload-intent";
import { redditButtons, type RedditRequest } from "./reddit-buttons";
import {
  saveRedditPostEffect,
  type RedditSaveDeps,
  type RedditSaveUi,
} from "./reddit-post-save";
import type { RedditPostSaveRequest } from "./reddit-save-button";

type RedditContentScriptLogicDeps = RedditSaveDeps &
  Pick<ContentScriptServicesDeps, "document" | "siteButtons">;

/** Saves the posts that the person chose with `reddit-buttons.ts`. */
export class RedditContentScriptLogic extends Logic<
  RedditContentScriptLogicDeps,
  Record<string, never>
> {
  private ui?: RedditSaveUi;
  /** A press from before the app can run before the app gives its events. */
  private readonly earlyTells: ((ui: RedditSaveUi) => void)[] = [];

  constructor(deps: RedditContentScriptLogicDeps) {
    super({ deps, initialState: {} });
  }

  attachEvents(
    events: RedditSaveUi["events"],
    { cacheEntities }: Pick<RedditSaveUi, "cacheEntities">,
  ): void {
    const ui = { events, cacheEntities };
    this.ui = ui;
    for (const tell of this.earlyTells.splice(0)) tell(ui);
  }

  protected override async onInitialize(): Promise<void> {
    const remove = connectSiteButtons(redditButtons, {
      document: this.deps.document,
      host: this.host,
      standing: this.deps.siteButtons,
    });
    // `registerCleanup` runs later, and a click between would still save.
    this.signal.addEventListener("abort", remove, { once: true });
  }

  private readonly host: SiteButtonsHost<RedditRequest> = {
    prepare: () => requestSidebarPreload(this.ui?.events),
    use: (request, onChange = () => {}) => {
      if (request.source === "bookmark") {
        void runBoundaryEffect(
          saveBookmarkedPostEffect(request.permalink, this.deps),
        );
        return;
      }
      this.savePost(request, onChange);
    },
    // No button on Reddit opens a page of Memex.
    openTab: () => {},
  };

  private savePost(
    { permalink, buttonGone, showReason }: RedditPostSaveRequest,
    onChange: SitePressListener,
  ): void {
    onChange("running");
    const tellUi = (tell: (ui: RedditSaveUi) => void): void => {
      if (this.ui) tell(this.ui);
      else this.earlyTells.push(tell);
    };
    // The pointer came near the button before the app could load this.
    if (!this.ui) tellUi(({ events }) => requestSidebarPreload(events));
    void runBoundaryEffect(
      saveRedditPostEffect({
        deps: this.deps,
        tellUi,
        permalink,
        buttonGone,
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() =>
            showReason(error instanceof Error ? error.message : String(error)),
          ),
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => onChange(Exit.isSuccess(exit) ? "done" : "failed")),
        ),
        // The save reported it.
        Effect.ignore,
      ),
    );
  }
}

/** The click saves a post for the user, so the save and its failure report finish also after a stop. */
function saveBookmarkedPostEffect(
  permalink: string,
  { bgModules, readSaveAccount, redditHttp }: RedditSaveDeps,
): Effect.Effect<void> {
  const report = (error: unknown) =>
    Effect.sync(() =>
      bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: { context: "cs-reddit-post-save", errorClass: "red" },
      }),
    );
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const account = yield* readSaveAccount();
      const post = yield* redditHttp
        .getPostDataByPermalink(permalink)
        .pipe(Effect.catch((error) => report(error).pipe(Effect.as(null))));
      yield* account.requireSame();
      yield* Effect.tryPromise({
        try: () =>
          bgModules.pageInteractions.createPageFromData({
            data: { ...post, url: permalink },
            expectedUserId: account.userId,
          }),
        catch: (error) => error,
      });
    }).pipe(Effect.catch((error) => report(error))),
  );
}
