// @vitest-environment happy-dom
import { createApp } from "@/features/core/tests";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { VideoRangeSelectorLogic } from "../video-range-selector/video-range-selector-logic";
import { getYoutubeActionTimes } from "./youtube-action-times";
import { YouTubeInjectionViewLogic } from "./youtube-injection-view-logic";
import { VideoRangeSelector } from "./youtube-lazy-parts";

// The tests open the timeline, and must not end while its code loads.
beforeAll(() => VideoRangeSelector.preload(), 30_000);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

it("shows playback time, one selected moment, or both range endpoints on Add Note", () => {
  const times = (timelineSelection: number[]) =>
    getYoutubeActionTimes({
      timelineSelection,
      videoTime: 633,
      videoDuration: 1200,
    });
  expect(times([]).noteTimestamp).toBe("10:33");
  expect(times([25]).noteTimestamp).toBe("05:00");
  expect(times([0, 75])).toMatchObject({
    noteTimestamp: "00:00 – 15:00",
    currentTimestamp: "10:33",
    addNoteTooltip: "Add note from 00:00 to 15:00",
  });
  expect(
    getYoutubeActionTimes({
      timelineSelection: [50, 100],
      videoTime: 0,
      videoDuration: 7200,
    }).noteTimestamp,
  ).toBe("01:00:00 – 02:00:00");
});

function createView(onTimelineStorageError = vi.fn()) {
  return new YouTubeInjectionViewLogic({
    youtubeToolbarSession: createApp().api.youtubeToolbarSession,
    injectionIdentity: Symbol(),
    initialInputs: {
      isOnYoutubePage: true,
      isMemexUIReady: true,
      isMobileInjection: false,
      isTimelineAlwaysShown: false,
      syncMountPoints: vi.fn(),
      summarizeVideo: vi.fn(),
      openTranscriptInSidebar: vi.fn(),
      onTimelineStorageError,
      captureMenuLoadError: vi.fn(),
      showMenuLoadError: vi.fn(),
    },
  });
}

it("closes after hover alone, but keeps the timeline open after use, reset and a remount in the tab", async () => {
  vi.useFakeTimers();
  const view = createView();
  await view.initialize();
  view.setTimelineHovered(true);
  expect(view.state.timelineOpen).toBe(true);
  view.setTimelineHovered(false);
  vi.advanceTimersByTime(400);
  expect(view.state.timelineOpen).toBe(false);

  const slider = new VideoRangeSelectorLogic({
    initialInputs: {
      selection: [],
      onSeek: vi.fn(),
      onChange: vi.fn(),
      onInteract: view.pinTimeline,
      videoTime: 0,
      videoDuration: 1200,
    },
  });
  await slider.initialize();
  view.setTimelineHovered(true);
  view.setTimelineHovered(false);
  slider.moveThumb(25, { activeThumbIndex: 0 });
  vi.advanceTimersByTime(400);
  expect(view.state.timelineOpen).toBe(true);
  slider.clearSelection();
  view.setTimelineHovered(false);
  vi.advanceTimersByTime(400);
  expect(view.state.timelineOpen).toBe(true);
  await slider.cleanup();
  await view.cleanup();

  const remount = createView();
  await remount.initialize();
  expect(remount.state.timelineOpen).toBe(true);
  await remount.cleanup();

  window.sessionStorage.clear();
  const fresh = createView();
  await fresh.initialize();
  expect(fresh.state.timelineOpen).toBe(false);
  await fresh.cleanup();
});

it("loads the timeline when the person comes to the bar, or at once when the tab remembers it", async () => {
  const load = vi.spyOn(VideoRangeSelector, "preload");
  const view = createView();
  await view.initialize();
  expect(load).not.toHaveBeenCalled();
  expect(view.state.isTimelineLoadDone).toBe(false);
  view.setTimelineHovered(true);
  await vi.waitFor(() => expect(view.state.isTimelineLoadDone).toBe(true));
  view.pinTimeline();
  await view.cleanup();

  load.mockClear();
  const remount = createView();
  await remount.initialize();
  expect(load).toHaveBeenCalled();
  expect(remount.state.isTimelinePinned).toBe(true);
  await vi.waitFor(() => expect(remount.state.isTimelineLoadDone).toBe(true));
  await remount.cleanup();
});

it("pins a thumb press before it moves and reports unavailable tab storage once", async () => {
  vi.useFakeTimers();
  const report = vi.fn();
  const view = createView(report);
  await view.initialize();
  const blocked = new DOMException("Access denied", "SecurityError");
  const write = vi
    .spyOn(window.sessionStorage, "setItem")
    .mockImplementation(() => {
      throw blocked;
    });
  const slider = new VideoRangeSelectorLogic({
    initialInputs: {
      selection: [],
      onSeek: vi.fn(),
      onChange: vi.fn(),
      onInteract: view.pinTimeline,
      videoTime: 0,
      videoDuration: 1200,
    },
  });
  await slider.initialize();
  const thumb = document.createElement("span");
  thumb.dataset.slot = "slider-thumb";
  slider.startSelection({
    target: thumb,
    currentTarget: document.createElement("div"),
    button: 0,
    isPrimary: true,
    clientX: 0,
    pointerId: 1,
    stopPropagation: vi.fn(),
  });
  view.setTimelineHovered(false);
  vi.advanceTimersByTime(400);
  expect(view.state.timelineOpen).toBe(true);
  slider.moveThumb(25, { activeThumbIndex: 0 });
  expect(write).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(blocked);
  await slider.cleanup();
  await view.cleanup();
});
