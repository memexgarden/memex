import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  resolveCurrentContentEntity,
  type CachedContentEntity,
} from "@/features/core/utils/content-entity-cache";
import { ContentScriptPageInfoController } from "@/features/global-ui-state/ui/content-script-page-info-controller";
import type { ContentScriptPartDeps } from "@/features/global-ui-state/ui/content-script-parts";
import type { AttachedPage } from "@/features/global-ui-state/ui/content-script-logic-types";
import type { InPageStandbyHandoff, PageWakeSettings } from "../../types";
import type {
  SiteShellBackground,
  SiteShellServices,
  SiteShellState,
} from "./types";

export interface SiteShellPageDeps {
  bgModules: Pick<
    SiteShellBackground,
    "errorHandling" | "inPageStandby" | "pageInteractions"
  >;
  events: EventEmitter<ExtUIEvent>;
  services: Pick<
    SiteShellServices,
    "contentExtraction" | "globalUIBrowser" | "logger" | "twitter"
  >;
  getSignal(): AbortSignal;
  getState(): Readonly<SiteShellState>;
  setState(updates: Partial<SiteShellState>): void;
  takePageStatus?: InPageStandbyHandoff["takePageStatus"];
  /** The page shows something that only the full in-page UI has. */
  onPageNeedsFullRuntime(): void;
  /** Null for a page on which the person cannot use the settings. */
  onPageSettings(settings: PageWakeSettings | null): void;
}

/**
 * Follows the page of the tab: its saved status, and whether the background
 * says that it needs the full in-page UI. It reads the page as that UI does.
 */
export class SiteShellPageController {
  private readonly pageInfo: ContentScriptPageInfoController;
  private readonly requests: LatestRequest;
  private pageKey: string | undefined;
  private url: string | undefined;
  /** The read of the open page. It ends also when the read fails. */
  private read: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SiteShellPageDeps) {
    this.requests = new LatestRequest(deps.getSignal);
    // The rest of the full UI's Logic is not there, and the reads use none.
    this.pageInfo = new ContentScriptPageInfoController({
      ...deps,
      getInputs: () => ({ takePageStatus: deps.takePageStatus }),
      getPageKey: () => this.pageKey,
      resolveCurrentContentEntity: () =>
        resolveCurrentContentEntity(deps.getState()),
      updatePageReadyForStorageOps: (
        pageReadyForStorageOps: boolean,
        updates: Partial<SiteShellState> = {},
      ) => deps.setState({ ...updates, pageReadyForStorageOps }),
      applySavedCurrentPageEntity: this.showSavedPage,
      loadNotesForContentId: async () => this.showNotes(),
    } as unknown as ContentScriptPartDeps);
  }

  /** Reads the open page, unless the shell shows it already. */
  load({ again = false } = {}): void {
    const url = window.location.href;
    const key = normalizeUrl(url);
    if (key === this.pageKey && !again) return;
    this.pageKey = key;
    this.url = url;
    this.deps.setState({
      contentEntities: {},
      csLoadError: undefined,
      csLoadState: "running",
      currentContentEntity: undefined,
      initialPersonalNoteCount: undefined,
      optimisticSavedContentEntityIds: new Set(),
      pageReadyForStorageOps: false,
      referencesByContentEntityId: {},
    });
    const signal = this.requests.start();
    void this.run(
      this.readPlan(url, signal),
      signal,
      "site-shell:read-page-plan",
    );
    this.read = this.run(
      this.pageInfo.loadPageInfoEffect(document.title, url, signal),
      signal,
      "cs-load-page-info-failed",
    );
  }

  /** The settings changed, and they decide what the page shows. */
  readSettingsAgain(): void {
    const signal = this.deps.getSignal();
    void this.run(
      this.readPlan(window.location.href, signal),
      signal,
      "site-shell:read-page-plan",
    );
  }

  stop(): void {
    this.requests.cancel();
  }

  /** The full Logic goes on with this page. */
  handOver(): Omit<AttachedPage, "userId"> {
    const { read, url } = this;
    return { url, read, stopRead: () => this.stop() };
  }

  private run(
    read: Effect.Effect<void, unknown>,
    signal: AbortSignal,
    context: string,
  ): Promise<void> {
    return runBoundaryEffect(read, { signal }).catch((error: unknown) => {
      if (signal.aborted) return;
      this.deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: { context, errorClass: "yellow" },
      });
      // The full in-page UI reads the page itself, and shows what fails.
      this.deps.onPageNeedsFullRuntime();
    });
  }

  private readPlan(
    url: string,
    signal: AbortSignal,
  ): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: () =>
        this.deps.bgModules.inPageStandby.readPagePlan({ url }, { signal }),
      catch: (error) => error,
    }).pipe(
      Effect.andThen((plan) =>
        Effect.sync(() => {
          if (signal.aborted || url !== window.location.href) return;
          if (plan.kind === "load-ui") this.deps.onPageNeedsFullRuntime();
          this.deps.onPageSettings(
            plan.kind !== "signed-out" && plan.settings
              ? // The settings plugin binds the shortcuts.
                { ...plan.settings, shortcuts: [] }
              : null,
          );
        }),
      ),
    );
  }

  private showSavedPage = (
    provisional: CachedContentEntity,
    saved: ContentEntity,
    initialPersonalNoteCount?: number,
  ): void => {
    const { [provisional.id]: _provisional, ...others } =
      this.deps.getState().contentEntities;
    const savedTitle = (saved as { title?: string | null }).title;
    const title =
      savedTitle || (provisional as { title?: string | null }).title;
    this.deps.setState({
      contentEntities: {
        ...others,
        [saved.id]: {
          ...saved,
          ...(title ? { title } : {}),
          unsaved: false,
        } as CachedContentEntity,
      },
      currentContentEntity: saved.id,
      initialPersonalNoteCount,
    });
  };

  /** The page marks the notes of the person, and only the full UI can. */
  private showNotes(): void {
    if ((this.deps.getState().initialPersonalNoteCount ?? 0) > 0) {
      this.deps.onPageNeedsFullRuntime();
    }
  }
}
