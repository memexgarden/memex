// @vitest-environment happy-dom
import {
  YOUTUBE_PAGE_ELEMENTS,
  type YoutubePageElement,
} from "@app/common/features/social-media/utils/youtube-page-elements";
import { privateSentryEvent } from "@app/common/features/error-handling/utils/failure-report";
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toSafeWord } from "@/features/product-analytics/utils/safe-values";
import { getMissingElementContext } from "./youtube-missing-element-report";

declare const happyDOM: DetachedWindowAPI;

type TestModule = typeof import("./test-youtube-injection");
type Injection = ReturnType<TestModule["createInjection"]>;

const startUrl = window.location.href;
const FIRST_VIDEO = "https://www.youtube.com/watch?v=abcdefghijk";
const NEXT_VIDEO = "https://www.youtube.com/watch?v=lmnopqrstuv";
let helpers: TestModule;
let injections: Injection[] = [];

/** A video that has loaded, as on each page that plays. */
function addVideo({ readyState = 4, width = 640 } = {}) {
  const video = document.createElement("video");
  Object.defineProperty(video, "readyState", { value: readyState });
  Object.defineProperty(video, "clientWidth", { value: width });
  document.body.append(video);
}

function addElement(element: "playerAnchor" | "playerLeftControls") {
  const node = document.createElement("div");
  if (element === "playerAnchor") node.id = "player";
  else node.className = "ytp-left-controls";
  document.body.append(node);
}

function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

async function open(
  url = FIRST_VIDEO,
  options: Parameters<TestModule["createInjection"]>[0] = {},
) {
  happyDOM.setURL(url);
  const injection = helpers.createInjection({
    viewerSourceUrl: undefined,
    player: null,
    ...options,
  });
  injections.push(injection);
  await injection.logic.initialize();
  return injection;
}

async function navigate(injection: Injection, url: string) {
  happyDOM.setURL(url);
  await injection.events.emit({ type: "page_urlChanged", url } as never);
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const reports = ({ errorEvents }: Injection) =>
  errorEvents.emitDetached.mock.calls.map(([event]) => event.options.context);

const ANCHOR = "youtube-element-missing-playerAnchor";
const CONTROLS = "youtube-element-missing-playerLeftControls";

describe("the report of a missing YouTube element", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    // A fresh module is what a new page load gives.
    vi.resetModules();
    helpers = await import("./test-youtube-injection");
  });

  afterEach(async () => {
    for (const { logic } of injections) await logic.cleanup();
    injections = [];
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    happyDOM.setURL(startUrl);
  });

  it("names each missing element once after 10 seconds, without a message to the person", async () => {
    addVideo();
    const injection = await open();

    await pass(9_900);
    expect(reports(injection)).toEqual([]);
    await pass(200);

    expect(reports(injection)).toEqual([ANCHOR, CONTROLS]);
    const [event] = injection.errorEvents.emitDetached.mock.calls[0];
    expect(event).toEqual({
      type: "captureError",
      error: new Error(ANCHOR),
      options: { context: ANCHOR, errorClass: "yellow" },
    });
    expect(injection.eventsOfType("showError")).toEqual([]);
    await pass(60_000);
    expect(reports(injection)).toHaveLength(2);
  });

  it("names only the element that is missing", async () => {
    addVideo();
    addElement("playerAnchor");
    const injection = await open();
    await pass(11_000);
    expect(reports(injection)).toEqual([CONTROLS]);
  });

  it("stays silent when the elements come within the time", async () => {
    addVideo();
    const injection = await open();
    await pass(9_000);
    addElement("playerAnchor");
    addElement("playerLeftControls");
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("starts the time again for the next video", async () => {
    addVideo();
    const injection = await open();
    await pass(6_000);
    await navigate(injection, NEXT_VIDEO);
    await pass(9_000);
    expect(reports(injection)).toEqual([]);
    await pass(1_500);
    expect(reports(injection)).toEqual([ANCHOR, CONTROLS]);
  });

  it("does not start the time again when YouTube reports the same video", async () => {
    addVideo();
    const injection = await open();
    await pass(6_000);
    await navigate(injection, `${FIRST_VIDEO}&t=20s`);
    await pass(4_100);
    expect(reports(injection)).toEqual([ANCHOR, CONTROLS]);
  });

  it("reports an element once for each page load, also after a new start", async () => {
    addVideo();
    const first = await open();
    await pass(11_000);
    await navigate(first, NEXT_VIDEO);
    await pass(11_000);
    expect(reports(first)).toEqual([ANCHOR, CONTROLS]);
    await first.logic.cleanup();

    const second = await open();
    await pass(11_000);
    expect(reports(second)).toEqual([]);
  });

  it("stays silent when the person leaves the video", async () => {
    addVideo();
    const injection = await open();
    await pass(5_000);
    await navigate(injection, "https://www.youtube.com/");
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent when the address changed and no event came yet", async () => {
    addVideo();
    const injection = await open();
    await pass(9_900);
    happyDOM.setURL(NEXT_VIDEO);
    await pass(1_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent after the injection stops", async () => {
    addVideo();
    const injection = await open();
    await injection.logic.cleanup();
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("counts only the time without a break in which the tab is visible", async () => {
    addVideo();
    setVisibility("hidden");
    const injection = await open();
    await pass(60_000);
    setVisibility("visible");
    await pass(6_000);
    setVisibility("hidden");
    await pass(60_000);
    setVisibility("visible");
    await pass(9_000);
    expect(reports(injection)).toEqual([]);
    await pass(1_500);
    expect(reports(injection)).toEqual([ANCHOR, CONTROLS]);
  });

  it("stays silent when the person hid or disabled the toolbar", async () => {
    addVideo();
    const injection = await open();
    // The view gives the session choice and the setting to the Logic like this.
    injection.logic.syncMountPoints(true);
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent when the person folded the toolbar away", async () => {
    addVideo();
    const injection = await open(FIRST_VIDEO, {
      localSettings: { [helpers.INTERFACE_VISIBLE_KEY]: false },
    });
    await pass(20_000);
    expect(injection.logic.state.isInterfaceVisible).toBe(false);
    expect(reports(injection)).toEqual([]);
  });

  it.each([
    ["no video", undefined],
    ["a video that loaded no media", { readyState: 0 }],
    ["only the hidden preview of the home page", { width: 0 }],
  ])("stays silent on a page with %s", async (_name, video) => {
    if (video) addVideo(video);
    const injection = await open();
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent when only another video than that of the player loaded", async () => {
    addVideo();
    const player = document.createElement("div");
    player.id = "movie_player";
    player.append(document.createElement("video"));
    document.body.append(player);
    const injection = await open();
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it.each([
    ["the mobile site", "https://m.youtube.com/watch?v=abcdefghijk", {}],
    ["YouTube Music", "https://music.youtube.com/watch?v=abcdefghijk", {}],
    ["a Short", "https://www.youtube.com/shorts/abcdefghijk", {}],
    [
      "the consent page",
      "https://consent.youtube.com/m?continue=https://www.youtube.com/watch?v=abcdefghijk",
      {},
    ],
    ["the mobile app", FIRST_VIDEO, { mobile: true }],
    [
      "the Memex viewer",
      "https://memex.garden/",
      { viewerSourceUrl: FIRST_VIDEO },
    ],
    [
      "a viewer over a video page",
      FIRST_VIDEO,
      { viewerSourceUrl: NEXT_VIDEO },
    ],
    [
      "a self-hosted server",
      FIRST_VIDEO,
      { publicOrigin: "https://memex.example.com" },
    ],
  ])("stays silent for %s", async (_name, url, options) => {
    addVideo();
    const injection = await open(url, options);
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it.each([
    [
      "the app on a tablet",
      { isMobileAppWebView: true, presentation: "pointer" },
    ],
    ["the mobile preview", { isMobilePreview: true }],
  ])("stays silent in %s", async (_name, deviceInfo) => {
    addVideo();
    const injection = await open();
    Object.assign(injection.globalState, { deviceInfo });
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent while a Memex viewer shows another video", async () => {
    addVideo();
    const { registerViewerYoutubeInjectionIntegration } =
      await import("@/features/core/utils/youtube-injection-integration");
    registerViewerYoutubeInjectionIntegration({
      sourceUrl: NEXT_VIDEO,
      ownerDocument: document,
      ownerWindow: window,
    });
    const injection = await open();
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent on the landing demo", async () => {
    addVideo();
    document.body.dataset.memexYoutubeDemoSurface = "landing-viewer";
    const injection = await open();
    await pass(20_000);
    delete document.body.dataset.memexYoutubeDemoSurface;
    expect(reports(injection)).toEqual([]);
  });

  it("stays silent after an extension update cut the page off", async () => {
    addVideo();
    const injection = await open();
    injection.webExtension.isRuntimeContextInvalidated.mockReturnValue(true);
    await pass(20_000);
    expect(reports(injection)).toEqual([]);
  });
});

it.each(Object.keys(YOUTUBE_PAGE_ELEMENTS) as YoutubePageElement[])(
  "keeps the name of %s through the filters of Sentry and PostHog",
  (element) => {
    const context = getMissingElementContext(element);
    const event = privateSentryEvent(
      { tags: { context }, exception: {} },
      { originalException: new Error(context) },
    );
    expect(event?.tags.context).toBe(context);
    expect(toSafeWord(context)).toBe(context);
  },
);
