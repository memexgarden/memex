import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { RpcEvent } from "@/features/web-extension-rpc/types";
import type { AuthBackgroundEvent } from "@/features/auth/logic/types";
import { waitForState } from "@/features/core/utils/wait-for-state";
import { waitForAbort } from "@/features/core/utils/cache-read";
import { DashboardUrlImportController } from "./dashboard-url-import-controller";
import type { FailedUrlInboxEntry } from "@app/common/features/page-interactions/types";
import { detectContentType } from "@app/common/features/core/utils/content/content-entity-utils";
import type {
  PendingSearchEntry,
  SaveContentBulkImportProgressTrigger,
} from "../types";
import type { GlobalUIPartDeps } from "./global-ui-host";

type GlobalUIUrlImportsControllerDeps = Pick<
  GlobalUIPartDeps,
  | "addContentEntitiesToCache"
  | "bgModules"
  | "createSaveContentBulkImportJobId"
  | "emitSharedEvent"
  | "getSignal"
  | "getState"
  | "persistSaveContentBulkImportProgressCache"
  | "plugins"
  | "reportContentProcessingError"
  | "setEntitySaving"
  | "setSharedState"
  | "setUnsavedInput"
  | "showOutOfCreditsOverlay"
  | "startOptimisticSaveContentBulkImportProgress"
  | "startSaveContentBulkImportProgress"
  | "subscribe"
  | "withTabBlockingEffect"
>;

const LINKS_WITHOUT_ACCOUNT_MESSAGE =
  "Your links were not saved. Sign in, then add them again.";

/**
 * Imports the URLs that the user adds on the dashboard. It shows a pending
 * search entry for each URL until the saved content replaces it.
 */
export class GlobalUIUrlImportsController {
  constructor(private readonly deps: GlobalUIUrlImportsControllerDeps) {}

  private get state() {
    return this.deps.getState();
  }

  private get signal() {
    return this.deps.getSignal();
  }

  private dashboardUrlImportControllerInstance: DashboardUrlImportController | null =
    null;

  /** Clears the dashboard URL imports on cleanup. */
  cleanUp(): void {
    this.dashboardUrlImportControllerInstance?.clear();
  }

  getDashboardUrlImportController(): DashboardUrlImportController {
    if (!this.dashboardUrlImportControllerInstance) {
      this.dashboardUrlImportControllerInstance =
        new DashboardUrlImportController({
          bgModules: this.deps.bgModules,
          getSignal: () => this.signal,
          getUserId: () => this.state.user?.id,
          waitForAccount: this.waitForAccount,
          getCachedContentEntity: (id) => this.state.contentEntities[id],
          addContentEntitiesToCache: (entities) =>
            this.deps.addContentEntitiesToCache(entities),
          setPendingSearchEntry: (id, entry) =>
            this.setPendingSearchEntry(id, entry),
          removePendingSearchEntry: (id) => this.removePendingSearchEntry(id),
          setEntitySaving: (entityId, saving) =>
            this.deps.setEntitySaving(entityId, saving),
          loadAutoTaggingRules: () =>
            this.deps.plugins.autoTagging.loadRulesIntoCache(),
          ensureTagEntitiesLoaded: (tagIds) =>
            this.deps.plugins.tags.ensureTagEntitiesLoaded(tagIds),
          emitSharedEvent: (event) => this.deps.emitSharedEvent(event),
          createBulkImportJobId: (trigger) =>
            this.deps.createSaveContentBulkImportJobId(trigger),
          startOptimisticBulkImportProgress: (params) =>
            this.deps.startOptimisticSaveContentBulkImportProgress(params),
          startBulkImportProgress: (params) =>
            this.deps.startSaveContentBulkImportProgress(params),
          storeQueuedBulkImport: (userId, job) =>
            this.deps.persistSaveContentBulkImportProgressCache({
              userId,
              job: { ...job, isExpanded: false, createdAt: Date.now() },
            }),
          removeCancelledBulkImportProgress: (jobId) => {
            const progress = this.state.saveContentBulkImportProgress;
            if (!jobId || !progress) return;
            const jobs = progress.jobs.filter((job) => job.id !== jobId);
            this.deps.setSharedState({
              saveContentBulkImportProgress: jobs.length ? { jobs } : null,
            });
            this.deps.persistSaveContentBulkImportProgressCache();
          },
          showOutOfCreditsOverlay: () => {
            if (!this.signal.aborted) this.deps.showOutOfCreditsOverlay();
          },
          reportProcessingError: (error, step) =>
            this.deps.reportContentProcessingError(error, step),
          recordUrlImportFailure: (params) =>
            this.recordDashboardUrlImportFailure(params),
        });
    }
    return this.dashboardUrlImportControllerInstance;
  }

  /**
   * The save queue keeps each save under its account, so links without a known
   * account stay in the page. The next account of the session never gets them.
   */
  private readonly waitForAccount = Effect.suspend(() => {
    const { user } = this.state;
    if (user) return Effect.succeed(user.id);
    return this.deps
      .withTabBlockingEffect(
        waitForState(
          this.deps,
          () =>
            this.state.user?.id ??
            (this.state.hasAuthSession === false ? null : undefined),
        ).pipe(
          Effect.raceFirst(this.waitForReplacedSession),
          Effect.raceFirst(waitForAbort(this.signal)),
        ),
      )
      .pipe(
        Effect.flatMap((userId) =>
          userId
            ? Effect.succeed(userId)
            : Effect.fail(new Error(LINKS_WITHOUT_ACCOUNT_MESSAGE)),
        ),
        Effect.tapError(({ message }) =>
          Effect.sync(() =>
            this.deps.emitSharedEvent({
              type: "showError",
              errorCategory: "red",
              message,
            }),
          ),
        ),
      );
  });

  private readonly waitForReplacedSession = Effect.callback<void>((resume) => {
    const stop = this.deps.bgModules.auth.events.listen(
      (e: AuthBackgroundEvent | RpcEvent) => {
        const event = (
          e.type === "RPC_EVENT" ? e.args[0] : e
        ) as AuthBackgroundEvent;
        if (event.type === "accountChangeStarted" && event.replacesAccount)
          resume(Effect.void);
      },
    );
    return Effect.sync(stop);
  });

  setPendingSearchEntry = (id: string, entry: PendingSearchEntry): void => {
    this.deps.setSharedState({
      pendingSearchEntries: {
        ...this.state.pendingSearchEntries,
        [id]: entry,
      },
    });
  };

  removePendingSearchEntry = (id: string): void => {
    if (!(id in this.state.pendingSearchEntries)) {
      return;
    }

    const nextEntries = { ...this.state.pendingSearchEntries };
    delete nextEntries[id];

    this.deps.setSharedState({
      pendingSearchEntries: nextEntries,
    });
  };

  private async recordDashboardUrlImportFailure(params: {
    url: string;
    normalizedUrl: string;
    source: FailedUrlInboxEntry["source"];
    failureCode?: string;
    failureMessage: string;
    expectedUserId?: string;
  }): Promise<FailedUrlInboxEntry> {
    return this.deps.bgModules.pageInteractions.upsertFailedUrlInboxEntry({
      url: params.url,
      normalized_url: params.normalizedUrl,
      content_type: detectContentType(params.url),
      source: params.source,
      failure_code: params.failureCode,
      failure_message: params.failureMessage,
      ...(params.expectedUserId !== undefined
        ? { expectedUserId: params.expectedUserId }
        : {}),
    });
  }

  importDashboardUrls = (
    params: {
      tagIds?: string[];
      source?: FailedUrlInboxEntry["source"];
      trigger?: SaveContentBulkImportProgressTrigger;
    } & (
      | { urls: [string]; expectedUserId?: string }
      | { urls: string[]; expectedUserId?: undefined }
    ),
  ): Promise<void> =>
    // The form closes before the server has the links, and a reload of the
    // mobile app would lose them. Imports can overlap, so each has its owner.
    runBoundaryEffect(
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const owner = {};
          this.deps.setUnsavedInput(owner, true);
          return owner;
        }),
        () =>
          this.getDashboardUrlImportController().importDashboardUrls(params),
        (owner) => Effect.sync(() => this.deps.setUnsavedInput(owner, false)),
      ),
    );

  removePendingUrlImportByFailedInboxId = (id: string): void => {
    this.getDashboardUrlImportController().removePendingByFailedInboxId(id);
  };

  getPendingUrlImportTrigger = (
    id: string,
  ): SaveContentBulkImportProgressTrigger | undefined => {
    return this.getDashboardUrlImportController().getPendingTrigger(id);
  };

  clearWebsiteAuthentication = (): void => {
    const userId = this.state.user?.id;
    if (userId) this.dashboardUrlImportControllerInstance?.hideItemsOf(userId);
    else this.dashboardUrlImportControllerInstance?.clear();
    this.deps.setSharedState({
      user: null,
      hasAuthSession: false,
      savingContentEntityIds: {},
    });
  };
}
