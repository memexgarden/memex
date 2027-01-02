import { Effect } from "effect";
import { isSaveCreditsErrorCode } from "@app/common/features/core/utils/billing/save-credits-error-code";
import {
  isProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
} from "@app/common/features/self-hosting/types";
import type { FailedUrlInboxEntry } from "@app/common/features/page-interactions/types";
import {
  detectContentType,
  getContentIdForUrl,
} from "@app/common/features/core/utils/content/content-entity-utils";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import { isAccountChangedError } from "@/features/core/utils/require-current-account";
import type {
  SaveContentBulkImportProgressListItem,
  SaveContentBulkImportProgressTrigger,
} from "../types";
import { savePdfUrlToLibrary } from "@/features/global-ui-state/utils/save-pdf-url";
import { getImportableWebUrl } from "./importable-web-url";
import {
  PENDING_URL_IMPORT_ID_PREFIX,
  safeNormalizeUrl,
  type PendingUrlImportItem,
} from "./pending-url-import";
import type { DashboardUrlImportController } from "./dashboard-url-import-controller";
import type { DashboardUrlImportHost } from "./dashboard-url-import-types";

const OPTIMISTIC_REQUEST_ID_PREFIX = "optimistic-save-content-import:";

export type ImportDashboardUrlsParams = {
  tagIds?: string[];
  source?: FailedUrlInboxEntry["source"];
  trigger?: SaveContentBulkImportProgressTrigger;
} & (
  | { urls: [string]; expectedUserId?: string }
  | { urls: string[]; expectedUserId?: undefined }
);

const tryAsync = <A>(run: () => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.tryPromise({ try: run, catch: (error) => error });

const recordFailureSafelyEffect = (
  host: DashboardUrlImportHost,
  params: Parameters<DashboardUrlImportHost["recordUrlImportFailure"]>[0],
): Effect.Effect<FailedUrlInboxEntry | undefined, unknown> =>
  tryAsync(() => host.recordUrlImportFailure(params)).pipe(
    Effect.catch((inboxError) => {
      if (isAccountChangedError(inboxError)) {
        return Effect.fail(inboxError);
      }
      host.reportProcessingError(inboxError, "record-url-import-failure");
      return Effect.succeed(undefined);
    }),
  );

export function runDashboardUrlImportEffect(
  controller: DashboardUrlImportController,
  host: DashboardUrlImportHost,
  params: ImportDashboardUrlsParams,
): Effect.Effect<void, unknown> {
  return Effect.suspend(() => {
    const source = params.source ?? "dashboard-manual";
    const trigger = params.trigger ?? "add-content";
    const tagIds = [...new Set((params.tagIds ?? []).filter(Boolean))];
    const importableUrls: string[] = [];
    const invalidUrls: string[] = [];
    let jobId: string | null = null;
    let receivedSaveResult = false;
    let pendingItems: PendingUrlImportItem[] = [];
    // A share names its account, so its save does not wait for the page.
    let owner = params.expectedUserId;
    let pageHadAccount = false;
    // The server keeps an accepted import. Its queued links stay hidden until
    // the owner returns.
    const endForChangedAccount = (): boolean => {
      const current = host.getUserId();
      if (current === owner || (!pageHadAccount && current === undefined))
        return false;
      controller.cancelPendingItems(
        pendingItems.filter((item) => !item.processingRequestId),
      );
      host.removeCancelledBulkImportProgress(jobId);
      return true;
    };

    const workflow = Effect.gen(function* () {
      for (const url of params.urls) {
        const trimmedUrl = url.trim();
        if (!trimmedUrl) {
          continue;
        }

        const importableUrl = getImportableWebUrl(trimmedUrl);
        if (importableUrl) importableUrls.push(importableUrl);
        else invalidUrls.push(trimmedUrl);
      }
      if (importableUrls.length + invalidUrls.length === 0) return;

      const now = Date.now();
      pendingItems = importableUrls.map((url, index) => ({
        pendingId: `${PENDING_URL_IMPORT_ID_PREFIX}${generateUUID()}`,
        url,
        normalizedUrl: safeNormalizeUrl(url),
        contentType: detectContentType(url),
        tagIds,
        trigger,
        createdAt: now + (importableUrls.length - index),
        loadState: "running",
      }));
      if (pendingItems.length > 0)
        controller.registerPendingItems(pendingItems);
      owner ??= yield* host.waitForAccount.pipe(
        Effect.tapError(() =>
          Effect.sync(() => controller.cancelPendingItems(pendingItems)),
        ),
      );
      pageHadAccount = host.getUserId() !== undefined;

      for (const url of invalidUrls) {
        yield* tryAsync(() =>
          host.recordUrlImportFailure({
            url,
            normalizedUrl: url,
            source,
            failureCode: "invalid-url-payload",
            failureMessage: "URL could not be imported.",
            expectedUserId: owner,
          }),
        );
      }
      if (importableUrls.length === 0) return;

      yield* Effect.forkDetach(
        tryAsync(() => host.loadAutoTaggingRules()).pipe(
          Effect.asVoid,
          Effect.catch((error) => {
            host.reportProcessingError(error, "load-auto-tagging-rules");
            return Effect.void;
          }),
        ),
        { startImmediately: true },
      );

      jobId = host.createBulkImportJobId(trigger);
      host.startOptimisticBulkImportProgress({
        jobId,
        urls: importableUrls,
        tagIds,
        trigger,
      });

      if (importableUrls.length === 1) {
        const url = importableUrls[0] as string;
        const pendingItem = pendingItems[0] as PendingUrlImportItem;
        const entity =
          detectContentType(url) === "pdf"
            ? yield* tryAsync(() =>
                savePdfUrlToLibrary({
                  url,
                  pageInteractions: host.bgModules.pageInteractions,
                  tagIds,
                  expectedUserId: owner,
                }),
              )
            : yield* tryAsync(() =>
                host.bgModules.pageInteractions.saveContentEntity({
                  data: {
                    url,
                    external_id: getContentIdForUrl(url),
                  },
                  ...(tagIds.length > 0 ? { tag_ids: tagIds } : {}),
                  expectedUserId: owner,
                }),
              );
        receivedSaveResult = true;
        if (endForChangedAccount()) return;
        host.startBulkImportProgress({
          jobId,
          items: [
            {
              processingRequestId: `${OPTIMISTIC_REQUEST_ID_PREFIX}${jobId}:complete:0`,
              url,
              status: "succeeded",
              contentEntityId: entity.id,
              entityFetched: true,
            },
          ],
          tagIds,
          trigger,
        });
        yield* controller.finalizePendingImport({
          pendingId: pendingItem.pendingId,
          url,
          entity,
          ownerId: owner,
          expectedUserId: params.expectedUserId,
        });
        return;
      }

      const result = yield* tryAsync(() =>
        host.bgModules.pageInteractions.saveContentEntityBatch({
          items: importableUrls.map((url) => ({
            data: {
              url,
              external_id: getContentIdForUrl(url),
            },
            ...(tagIds.length > 0 ? { tag_ids: tagIds } : {}),
          })),
          expectedUserId: owner,
        }),
      );
      receivedSaveResult = true;
      const batchJobId = jobId;
      if (!batchJobId) {
        return;
      }

      const progressItems: SaveContentBulkImportProgressListItem[] = [];
      const ranOutOfCredits = result.results.some(
        (item) => !item.ok && isSaveCreditsErrorCode(item.errorCode),
      );
      result.results.forEach((item, index) => {
        const url = importableUrls[index];
        const pendingItem = pendingItems[index];
        if (!url || !pendingItem) {
          return;
        }

        if (!item.ok) {
          progressItems.push({
            processingRequestId: `${OPTIMISTIC_REQUEST_ID_PREFIX}${batchJobId}:failed:${index}`,
            url,
            status: "failed",
            error: item.error,
          });
          return;
        }

        if ("queued" in item) {
          pendingItem.processingRequestId = item.processingRequestId;
          progressItems.push({
            processingRequestId: item.processingRequestId,
            url,
            status: "queued",
          });
          return;
        }

        progressItems.push({
          processingRequestId: `${OPTIMISTIC_REQUEST_ID_PREFIX}${batchJobId}:complete:${index}`,
          url,
          status: "succeeded",
          contentEntityId: item.entity.id,
          entityFetched: true,
        });
      });

      if (endForChangedAccount()) {
        const queued = progressItems.filter((item) => item.status === "queued");
        if (owner !== undefined && queued.length > 0) {
          controller.hideItems(
            pendingItems.filter((item) => item.processingRequestId),
            owner,
          );
          host.storeQueuedBulkImport(owner, {
            id: batchJobId,
            items: queued,
            tagIds,
            trigger,
          });
        }
        return;
      }

      host.startBulkImportProgress({
        jobId: batchJobId,
        items: progressItems,
        tagIds,
        trigger,
      });

      if (ranOutOfCredits) {
        host.showOutOfCreditsOverlay();
      }

      yield* Effect.forEach(
        result.results,
        (item, index) =>
          Effect.gen(function* () {
            const url = importableUrls[index];
            const pendingItem = pendingItems[index];
            if (!url || !pendingItem) {
              return;
            }

            if (!item.ok) {
              if (isProviderNotConfiguredError(item, "social")) {
                controller.cancelPendingItems([pendingItem]);
                host.emitSharedEvent({
                  type: "showError",
                  errorCategory: "red",
                  message: item.error,
                  errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
                });
                return;
              }
              if (!isSaveCreditsErrorCode(item.errorCode)) {
                host.reportProcessingError(
                  new Error(item.error),
                  "dashboard-url-import-item",
                );
              }
              const failedEntry = yield* recordFailureSafelyEffect(host, {
                url,
                normalizedUrl: safeNormalizeUrl(url),
                source,
                failureCode: item.errorCode ?? "save-content-entity-error",
                failureMessage: item.error,
                expectedUserId: owner,
              });
              if (endForChangedAccount()) return;
              controller.markPendingFailed({
                pendingId: pendingItem.pendingId,
                errorMessage: item.error,
                failedUrlInboxEntryId: failedEntry?.id,
              });
              return;
            }

            if ("queued" in item) {
              return;
            }

            yield* controller.finalizePendingImport({
              pendingId: pendingItem.pendingId,
              url,
              entity: item.entity,
              ownerId: owner,
            });
          }),
        { concurrency: "unbounded" },
      );
    });

    return workflow.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          // No account was known, and the rows are already gone.
          if (owner === undefined) return yield* Effect.fail(error);
          if (isAccountChangedError(error)) {
            controller.cancelPendingItems(pendingItems);
            host.removeCancelledBulkImportProgress(jobId);
            // The page already shows the next account.
            if (!params.expectedUserId && host.getUserId() !== owner) return;
            return yield* Effect.fail(error);
          }
          if (endForChangedAccount()) {
            host.reportProcessingError(error, "dashboard-url-import");
            return yield* Effect.fail(error);
          }
          const failureMessage =
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : "Import failed";
          if (receivedSaveResult) {
            host.reportProcessingError(error, "finalize-dashboard-url-import");
            return;
          }
          if (isProviderNotConfiguredError(error, "social")) {
            controller.cancelPendingItems(pendingItems);
            host.removeCancelledBulkImportProgress(jobId);
            host.emitSharedEvent({
              type: "showError",
              errorCategory: "red",
              message: failureMessage,
              errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
            });
            return yield* Effect.fail(error);
          }
          const errorCode =
            error && typeof error === "object"
              ? (error as { errorCode?: unknown }).errorCode
              : undefined;
          const ranOutOfCredits = isSaveCreditsErrorCode(errorCode);
          if (!ranOutOfCredits) {
            host.reportProcessingError(error, "dashboard-url-import");
          }
          const failedEntries: Array<FailedUrlInboxEntry | undefined> = [];
          yield* Effect.forEach(importableUrls, (url) =>
            recordFailureSafelyEffect(host, {
              url,
              normalizedUrl: safeNormalizeUrl(url),
              source,
              failureCode: "save-content-entity-error",
              failureMessage,
              expectedUserId: owner,
            }).pipe(
              Effect.tap((entry) =>
                Effect.sync(() => {
                  failedEntries.push(entry);
                }),
              ),
            ),
          ).pipe(
            Effect.catch((inboxError) => {
              if (isAccountChangedError(inboxError)) {
                controller.cancelPendingItems(pendingItems);
                host.removeCancelledBulkImportProgress(jobId);
              } else {
                controller.failPendingItems(
                  pendingItems,
                  failureMessage,
                  failedEntries,
                );
              }
              return Effect.fail(inboxError);
            }),
          );
          if (endForChangedAccount()) return yield* Effect.fail(error);
          controller.failPendingItems(
            pendingItems,
            failureMessage,
            failedEntries,
          );
          if (jobId) {
            host.startBulkImportProgress({
              jobId,
              items: importableUrls.map((url, index) => ({
                processingRequestId: `${OPTIMISTIC_REQUEST_ID_PREFIX}${jobId}:error:${index}`,
                url,
                status: "failed",
                error: failureMessage,
              })),
              tagIds,
              trigger,
            });
          }
          if (ranOutOfCredits) {
            host.showOutOfCreditsOverlay();
          }
          return yield* Effect.fail(error);
        }),
      ),
    );
  });
}
