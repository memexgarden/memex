import { describe, expect, it } from "vitest";
import type { MobileAppUpdateState } from "./mobile-app-update-logic";
import { deriveMobileAppUpdateViewState } from "./view-state";

const idle: MobileAppUpdateState = {
  hasManualUpdateAvailable: false,
  hasManualDownloadedUpdate: false,
  fetchUpdateState: "pristine",
  fetchUpdateError: null,
  isReloadingUpdate: false,
  nativeAppUpdate: null,
  openNativeStoreState: "pristine",
  openNativeStoreError: null,
  reloadUpdateError: null,
  shouldReloadWhenUpdatePending: false,
};

const updates = {
  isStartupProcedureRunning: false,
  isUpdateAvailable: false,
  isUpdatePending: false,
  isChecking: false,
  isDownloading: false,
};

describe("deriveMobileAppUpdateViewState", () => {
  it("waits for the shell theme before showing a pending update", () => {
    const pending = { ...updates, isUpdatePending: true };
    for (const isPresentationReady of [false, true]) {
      expect(
        deriveMobileAppUpdateViewState(idle, {
          updates: pending,
          isPresentationReady,
        }),
      ).toMatchObject({
        hasDownloadedUpdateReady: true,
        shouldShowUpdateOverlay: isPresentationReady,
        isMobileShellReady: isPresentationReady,
      });
    }
  });

  it("keeps the shell clear during a check and shows the overlay during download", () => {
    const view = (snapshot: typeof updates) =>
      deriveMobileAppUpdateViewState(idle, {
        updates: snapshot,
        isPresentationReady: true,
      });
    expect(view({ ...updates, isChecking: true }).shouldShowUpdateOverlay).toBe(
      false,
    );
    expect(
      view({ ...updates, isDownloading: true }).shouldShowUpdateOverlay,
    ).toBe(true);
  });

  it("keeps the reload button busy while Expo catches up with a manual download", () => {
    expect(
      deriveMobileAppUpdateViewState(
        {
          ...idle,
          hasManualDownloadedUpdate: true,
          shouldReloadWhenUpdatePending: true,
        },
        { updates, isPresentationReady: true },
      ),
    ).toMatchObject({
      hasDownloadedUpdateReady: true,
      shouldShowUpdateOverlay: true,
      isReloadAppButtonLoading: true,
    });
  });

  it("shows the failure of the action that the update button runs", () => {
    const failed = {
      ...idle,
      fetchUpdateError: "Download failed",
      openNativeStoreError: "Store unavailable",
      reloadUpdateError: "Reload failed",
    };
    const errorOf = (state: MobileAppUpdateState) =>
      deriveMobileAppUpdateViewState(state, {
        updates,
        isPresentationReady: true,
      }).actionError;
    expect(errorOf(idle)).toBeNull();
    expect(errorOf(failed)).toBe("Download failed");
    expect(errorOf({ ...failed, hasManualDownloadedUpdate: true })).toBe(
      "Reload failed",
    );
    expect(
      errorOf({
        ...failed,
        nativeAppUpdate: {
          status: "available",
          platform: "ios",
          currentVersion: "1",
          latestVersion: "2",
          storeUrl: "https://apps.apple.com/",
        },
      }),
    ).toBe("Store unavailable");
  });
});
