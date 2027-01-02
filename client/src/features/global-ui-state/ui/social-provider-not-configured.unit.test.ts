// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import {
  ProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
} from "@app/common/features/self-hosting/types";
import { isNonRetryableSaveErrorCode } from "@/features/page-interactions/utils/save-outbox";
import { buildSaveErrorEvent } from "@/features/mobile-sidebar-page/utils/sidebar-command-events";
import { DashboardUrlImportController } from "@/features/global-ui-state/ui/dashboard-url-import-controller";
import type { DashboardUrlImportHost } from "@/features/global-ui-state/ui/dashboard-url-import-types";

describe("social provider not configured client surfaces", () => {
  it("treats SOCIAL_PROVIDER_NOT_CONFIGURED as non-retryable in the save outbox", () => {
    expect(
      isNonRetryableSaveErrorCode(SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE),
    ).toBe(true);
    expect(isNonRetryableSaveErrorCode("OTHER_ERROR")).toBe(false);
  });

  it("carries the typed errorCode on mobile save error events", () => {
    const event = buildSaveErrorEvent(new ProviderNotConfiguredError("social"));
    expect(event).toMatchObject({
      type: "showError",
      errorCategory: "red",
      errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
    });
  });

  it("cancels pending dashboard import without recording a failed inbox entry", async () => {
    const emitted: unknown[] = [];
    const removedPending: string[] = [];
    const recordUrlImportFailure = vi.fn();
    const reportProcessingError = vi.fn();
    const removeCancelledBulkImportProgress = vi.fn();

    const host: DashboardUrlImportHost = {
      bgModules: {
        pageInteractions: {
          saveContentEntity: vi.fn(async () => {
            throw new ProviderNotConfiguredError("social");
          }),
        },
      } as never,
      getSignal: () => new AbortController().signal,
      getUserId: () => "user-1",
      waitForAccount: Effect.succeed("user-1"),
      getCachedContentEntity: () => undefined,
      addContentEntitiesToCache: vi.fn(),
      setPendingSearchEntry: vi.fn(),
      removePendingSearchEntry: (id) => {
        removedPending.push(id);
      },
      setEntitySaving: vi.fn(),
      loadAutoTaggingRules: async () => [],
      ensureTagEntitiesLoaded: async () => undefined,
      emitSharedEvent: (event) => {
        emitted.push(event);
      },
      createBulkImportJobId: () => "job-1",
      startOptimisticBulkImportProgress: vi.fn(),
      startBulkImportProgress: vi.fn(),
      storeQueuedBulkImport: vi.fn(),
      removeCancelledBulkImportProgress,
      showOutOfCreditsOverlay: vi.fn(),
      reportProcessingError,
      recordUrlImportFailure,
    };

    const controller = new DashboardUrlImportController(host);
    await expect(
      Effect.runPromise(
        controller.importDashboardUrls({
          urls: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
        }),
      ),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);

    expect(removedPending).toHaveLength(1);
    expect(removeCancelledBulkImportProgress).toHaveBeenCalledWith("job-1");
    expect(recordUrlImportFailure).not.toHaveBeenCalled();
    expect(reportProcessingError).not.toHaveBeenCalled();
    expect(controller.hasRunningPendingImports()).toBe(false);
    expect(emitted).toContainEqual(
      expect.objectContaining({
        type: "showError",
        errorCategory: "red",
        errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
      }),
    );
  });
});
