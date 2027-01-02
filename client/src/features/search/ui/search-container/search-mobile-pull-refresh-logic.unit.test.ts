// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { SearchMobilePullRefreshLogic } from "./search-mobile-pull-refresh-logic";

/** A pull that is long enough to refresh when the finger lifts. */
async function pullFarEnough() {
  const refreshContentFromPullGesture = vi.fn();
  const indicator = document.createElement("div");
  const logic = new SearchMobilePullRefreshLogic({
    searchLogic: {
      state: { loadState: "success" },
      refreshContentFromPullGesture,
    } as never,
    initialInputs: {
      isMobilePhoneDashboard: true,
      isDragSelectionActive: false,
      scrollContainerRef: { current: document.createElement("div") },
      indicatorRef: { current: indicator },
    },
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  const touchAt = (clientY: number) => ({
    target: null,
    touches: [{ clientY }],
    preventDefault: () => {},
  });
  logic.handleTouchStart(touchAt(0));
  logic.handleTouchMove(touchAt(400));
  expect(indicator.dataset.accepted).toBe("true");
  return { logic, indicator, refresh: refreshContentFromPullGesture };
}

it("refreshes when the finger lifts after a long pull", async () => {
  const { logic, refresh } = await pullFarEnough();

  logic.finish();

  expect(refresh).toHaveBeenCalledOnce();
});

it("does not refresh when the system cancels the touch", async () => {
  const { logic, indicator, refresh } = await pullFarEnough();

  logic.cancel();
  logic.finish();

  expect(refresh).not.toHaveBeenCalled();
  expect(indicator.style.visibility).toBe("hidden");
});
