// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { createSiteButtonsStage } from "@/features/core/live/site-buttons/site-buttons-stage";
import type { SiteButtonsLoadReason } from "@/features/core/live/site-buttons/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { VideoTranscriptionLogic } from "./logic";
import { videoActionButtons } from "./video-action-buttons";

const POST_URL = "https://www.tiktok.com/@memex/video/7234567890123456789";
const FEED_URL = "https://www.tiktok.com/foryou";
const REDDIT_URL = "https://www.reddit.com/r/memex/comments/abc123/post/";

const openPage = (url: string) =>
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
const getButtons = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".memex-video-overlay"),
    (overlay) => ({
      overlay,
      button: overlay.shadowRoot!.querySelector("button")!,
    }),
  );
const isShown = (overlay: HTMLElement) => overlay.style.opacity !== "0";
const hover = (type: "mouseover" | "mouseout") =>
  document
    .querySelector("video")!
    .dispatchEvent(new MouseEvent(type, { bubbles: true }));

function placeVideo(video = document.querySelector("video")!) {
  video.getBoundingClientRect = () =>
    ({
      left: 10,
      right: 410,
      top: 20,
      bottom: 620,
      width: 400,
      height: 600,
    }) as DOMRect;
}

/** An idle tab with its buttons. The test plays the app. */
async function setupIdleTab({
  url = POST_URL,
  html = "<video></video>",
}: { url?: string; html?: string } = {}) {
  openPage(url);
  document.body.innerHTML = html;
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://memex${path}` },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const loads: SiteButtonsLoadReason[] = [];
  const stage = createSiteButtonsStage({
    loadButtons: async () => videoActionButtons,
    loadApp: (reason) => void loads.push(reason),
    memexOrigin: "https://memex.garden",
    openTab: () => {},
    onLoadFailure: (error) => {
      throw error;
    },
  });
  onTestFinished(() => stage.remove());
  stage.show(["video"]);
  await new Promise((resolve) => setTimeout(resolve));
  return {
    loads,
    stage,
    /** The app is there, and its Logic answers the buttons. */
    startLogic: async () => {
      const events = new EventEmitter<ExtUIEvent>();
      const emitted: ExtUIEvent[] = [];
      events.listen((event) => void emitted.push(event));
      const logic = new VideoTranscriptionLogic({
        events,
        siteButtons: stage,
      } as unknown as ConstructorParameters<typeof VideoTranscriptionLogic>[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return { emitted, events, logic };
    },
  };
}

it("shows the button of a video without an app", async () => {
  const { loads } = await setupIdleTab();
  const [{ overlay, button }] = getButtons();
  expect(button.getAttribute("aria-label")).toBe("Memex video actions");
  expect(button.tabIndex).toBe(0);
  expect(button.querySelector("img")?.src).toBe(
    "chrome-extension://memex/public/files/icons/memexlogosolid.svg",
  );
  expect(isShown(overlay)).toBe(false);
  placeVideo();
  hover("mouseover");
  expect(isShown(overlay)).toBe(true);
  expect([overlay.style.top, overlay.style.left]).toEqual(["30px", "368px"]);
  hover("mouseout");
  expect(isShown(overlay)).toBe(false);
  expect(loads).toEqual([]);
});

it("loads the app when the person comes near the button", async () => {
  const { loads } = await setupIdleTab();
  getButtons()[0].overlay.dispatchEvent(new Event("pointerdown"));
  expect(loads).toEqual(["hint"]);
});

it("opens one menu for the presses from before the app", async () => {
  const { loads, startLogic } = await setupIdleTab();
  const [{ overlay, button }] = getButtons();
  const video = document.querySelector("video")!;
  placeVideo();
  hover("mouseover");
  video.currentTime = 7;
  button.click();
  video.currentTime = 9;
  button.click();
  expect(loads).toEqual(["use"]);
  expect(button.getAttribute("aria-busy")).toBe("true");
  // The menu needs the button at its place.
  hover("mouseout");
  expect(isShown(overlay)).toBe(true);

  const { emitted, events } = await startLogic();
  expect(emitted).toEqual([
    {
      type: "videoActionMenuRequested",
      targetElement: overlay,
      video,
      startTime: 7,
      placement: "bottom-end",
      canShowTranscript: true,
    },
  ]);
  expect(button.hasAttribute("aria-busy")).toBe(false);
  expect(isShown(overlay)).toBe(false);
  expect(getButtons()).toHaveLength(1);

  // The page of another video can be open when the person chooses.
  openPage(FEED_URL);
  events.emitDetached({
    type: "videoActionRequested",
    action: "transcript",
    targetElement: overlay,
    startTime: 7,
  });
  expect(emitted.at(-1)).toMatchObject({
    type: "sidebarOpen",
    readerContent: { sourceUrl: POST_URL },
  });
});

it("offers a new try after a failed load, and opens one menu then", async () => {
  const { stage, startLogic } = await setupIdleTab();
  const [{ button }] = getButtons();
  button.click();
  stage.tellWaiting("failed");
  expect(button.hasAttribute("aria-busy")).toBe(false);
  button.click();
  expect(button.getAttribute("aria-busy")).toBe("true");
  const { emitted } = await startLogic();
  expect(emitted).toHaveLength(1);
});

it("takes the buttons away with the Logic that answers them", async () => {
  const { startLogic } = await setupIdleTab();
  const { logic } = await startLogic();
  expect(getButtons()).toHaveLength(1);
  await logic.cleanup();
  expect(document.body.innerHTML).toBe("<video></video>");
});

it("replaces the button that a script from before an update left", async () => {
  await setupIdleTab({
    html: '<video></video><div class="memex-video-overlay"></div>',
  });
  expect(getButtons()).toHaveLength(1);
});

it("follows the videos and the address of the page", async () => {
  await setupIdleTab({ url: FEED_URL });
  expect(getButtons()).toHaveLength(0);
  openPage(POST_URL);
  document.body.append(document.createElement("p"));
  await vi.waitFor(() => expect(getButtons()).toHaveLength(1));

  const added = document.createElement("div");
  added.innerHTML = "<video></video>";
  document.body.append(added);
  await vi.waitFor(() => expect(getButtons()).toHaveLength(2));
  added.remove();
  await vi.waitFor(() => expect(getButtons()).toHaveLength(1));

  openPage(FEED_URL);
  window.dispatchEvent(new Event("popstate"));
  await vi.waitFor(() => expect(getButtons()).toHaveLength(0));
});

it("finds a video that comes late in the shadow root of Reddit's player", async () => {
  await setupIdleTab({
    url: REDDIT_URL,
    html: "<shreddit-player></shreddit-player>",
  });
  const player = document.querySelector("shreddit-player")!;
  const shadow = player.attachShadow({ mode: "open" });
  await vi.waitFor(
    () => {
      shadow.append(document.createElement("video"));
      expect(getButtons()).toHaveLength(1);
    },
    { timeout: 4000, interval: 100 },
  );
});

it("does not search a page again in which nothing changes", async () => {
  await setupIdleTab();
  const search = vi.spyOn(document, "querySelectorAll");
  await new Promise((resolve) => setTimeout(resolve, 2300));
  expect(search).not.toHaveBeenCalled();
  document.body.append(document.createElement("p"));
  // The post of a video can show later than the video.
  await vi.waitFor(() => expect(search).toHaveBeenCalled(), { timeout: 4000 });
});
