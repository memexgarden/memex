// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://x.com/home"}
import { expect, it, onTestFinished, vi } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { XVideoSummaryContentScriptLogic } from "./x-video-summary-content-script-logic";
import {
  buttons,
  createTestDeps,
  post,
  settle,
} from "./x-video-summary-content-script-logic-test-fixtures";

it("loads the sidebar when the pointer rests on a video button or the person presses it", async () => {
  onTestFinished(() => document.body.replaceChildren());
  const { deps, events, emitted } = createTestDeps();
  await setupLogicTest({}, () => {
    const logic = new XVideoSummaryContentScriptLogic(deps);
    logic.attachEvents(events, {
      getUserId: () => "reader",
      getHighlightColor: () => undefined,
      cacheEntities: () => {},
      isPageHelper: undefined,
    });
    return logic;
  });
  const video = post(1);
  await settle();
  const [button] = buttons(video);

  button.dispatchEvent(new MouseEvent("pointerenter"));
  expect(emitted).toEqual([]);
  await vi.waitFor(() =>
    expect(emitted).toEqual([{ type: "sidebarPreloadRequested" }]),
  );
  button.dispatchEvent(new MouseEvent("pointerdown"));
  expect(emitted).toHaveLength(2);
});

it("loads the sidebar for a pointer that rested before the app gave its events", async () => {
  onTestFinished(() => document.body.replaceChildren());
  const { deps, events, emitted } = createTestDeps();
  const { logic } = await setupLogicTest(
    {},
    () => new XVideoSummaryContentScriptLogic(deps),
  );
  const video = post(1);
  await settle();
  const [button] = buttons(video);
  button.dispatchEvent(new MouseEvent("pointerdown"));
  logic.attachEvents(events, {
    getUserId: () => "reader",
    getHighlightColor: () => undefined,
    cacheEntities: () => {},
    isPageHelper: undefined,
  });
  expect(emitted).toEqual([{ type: "sidebarPreloadRequested" }]);
});
