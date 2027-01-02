// @vitest-environment happy-dom
import type { DetachedWindowAPI } from "happy-dom";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getYoutubeWatchTitle,
  showsEarlierYoutubePage,
  waitForOpenYoutubeVideo,
} from "./youtube-watch-page";

const setAddress = (url: string) =>
  (window as typeof window & { happyDOM: DetachedWindowAPI }).happyDOM.setURL(
    url,
  );

const FIRST = "aqz-KE-bpKQ";
const SECOND = "WhWc3b3KhnY";

const openAddress = (path: string) =>
  setAddress(`https://www.youtube.com${path}`);

function showVideo(id: string, title: string) {
  document.body.innerHTML = `<ytd-app><ytd-watch-metadata video-id="${id}"><h1> ${title} </h1></ytd-watch-metadata></ytd-app>`;
}

beforeEach(() => {
  vi.useFakeTimers();
  openAddress(`/watch?v=${FIRST}`);
  document.title =
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film - YouTube";
  showVideo(
    FIRST,
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
  );
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  openAddress("/");
});

it("gives the title of the open video only after YouTube shows that video", () => {
  expect(getYoutubeWatchTitle()).toBe(
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
  );

  openAddress(`/watch?v=${SECOND}`);
  expect(showsEarlierYoutubePage()).toBe(true);
  expect(getYoutubeWatchTitle()).toBeUndefined();

  showVideo(SECOND, "Spring - Blender Open Movie");
  expect(showsEarlierYoutubePage()).toBe(false);
  expect(getYoutubeWatchTitle()).toBe("Spring - Blender Open Movie");
});

it("has no title of the first video that a search page opens, until YouTube shows it", () => {
  document.body.innerHTML = "<ytd-app></ytd-app>";
  document.title = "blender - YouTube";
  expect(showsEarlierYoutubePage()).toBe(true);
  expect(getYoutubeWatchTitle()).toBeUndefined();
});

it("reads nothing from the mobile site, which has other elements", () => {
  document.body.innerHTML = "<ytm-app></ytm-app>";
  expect(showsEarlierYoutubePage()).toBe(false);
  expect(getYoutubeWatchTitle()).toBeUndefined();
});

it("ignores the hidden watch page on a Short", () => {
  openAddress(`/shorts/${SECOND}`);
  expect(showsEarlierYoutubePage()).toBe(false);
  expect(getYoutubeWatchTitle()).toBeUndefined();
});

it("waits until the page shows the open video, at most 5 seconds", async () => {
  openAddress(`/watch?v=${SECOND}`);
  const onShown = vi.fn();
  void Effect.runPromise(waitForOpenYoutubeVideo()).then(onShown);
  await vi.advanceTimersByTimeAsync(900);
  expect(onShown).not.toHaveBeenCalled();
  showVideo(SECOND, "Spring - Blender Open Movie");
  await vi.advanceTimersByTimeAsync(50);
  expect(onShown).toHaveBeenCalledOnce();

  showVideo(
    FIRST,
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
  );
  const onGivenUp = vi.fn();
  void Effect.runPromise(waitForOpenYoutubeVideo()).then(onGivenUp);
  await vi.advanceTimersByTimeAsync(4_900);
  expect(onGivenUp).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(onGivenUp).toHaveBeenCalledOnce();
});
