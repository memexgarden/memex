// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.instagram.com/reels/"}
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { InstagramContentScriptLogic } from "../instagram-content-script-logic";

const { toasts } = vi.hoisted(() => ({ toasts: [] as unknown[] }));
vi.mock(
  "@/features/core/ui/components/responsive-toast-provider/toast-requests",
  () => ({
    requestToast: (toast: unknown) => toasts.push(toast),
  }),
);

let unmount: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `extension:/${path}` },
  });
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  document.body.innerHTML = "";
  toasts.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

type Box = { left: number; top: number; width: number; height: number };
const place = (element: Element, box: Box) => {
  const rect = {
    ...box,
    right: box.left + box.width,
    bottom: box.top + box.height,
  };
  element.getBoundingClientRect = () => rect as DOMRect;
};
const frame = { left: 10, top: 20, width: 400, height: 600 };

function addVideo(box: Box = frame, parent = "article") {
  const host = document.createElement(parent);
  const video = document.createElement("video");
  let currentTime = 0;
  let duration = Number.NaN;
  Object.defineProperties(video, {
    currentTime: {
      get: () => currentTime,
      set: (value: number) => {
        currentTime = value;
      },
    },
    duration: { get: () => duration },
  });
  host.append(video);
  document.body.append(host);
  place(host, box);
  place(video, box);
  return {
    host,
    video,
    play(time: number, total: number) {
      currentTime = time;
      duration = total;
      video.dispatchEvent(new Event("timeupdate"));
    },
  };
}

async function start({
  muted = null,
  saveMuted = () => Promise.resolve(),
}: {
  muted?: boolean | null | Promise<boolean | null>;
  saveMuted?: (muted: boolean) => Promise<void>;
} = {}) {
  const savedMuted: boolean[] = [];
  const reported: unknown[] = [];
  const deps = {
    document,
    bgModules: {
      instagram: {
        getVideoMutedPreference: () => Promise.resolve(muted),
        setVideoMutedPreference: (value: boolean) => {
          savedMuted.push(value);
          return saveMuted(value);
        },
      },
      errorHandling: {
        events: { emitDetached: (event: unknown) => reported.push(event) },
      },
    },
  };
  const logic = new InstagramContentScriptLogic(
    deps as unknown as ContentScriptServicesDeps,
  );
  await logic.initialize();
  await settle();
  unmount = () => logic.cleanup();
  return { savedMuted, reported };
}

/** The parts of the controller in the host of a video. */
function controllerOf(host: Element) {
  const root = Array.from(host.children)
    .map((child) => child.shadowRoot)
    .find(Boolean)?.firstElementChild as HTMLElement;
  if (!root) {
    return null;
  }
  const [mark, range, time, speed, volume] = root.children as unknown as [
    HTMLButtonElement,
    HTMLInputElement,
    HTMLSpanElement,
    HTMLElement,
    HTMLElement,
  ];
  const [speedButton, speedPanel] = speed.children as unknown as HTMLElement[];
  const [volumeButton, volumePanel] =
    volume.children as unknown as HTMLElement[];
  return {
    root,
    mark,
    range,
    time,
    speedButton,
    speedPanel,
    speedInput: speedPanel.children[0] as HTMLInputElement,
    volumeButton,
    volumePanel,
    volumeInput: volumePanel.children[0] as HTMLInputElement,
    muteButton: volumePanel.children[1] as HTMLButtonElement,
  };
}
const point = (clientX: number, clientY: number) =>
  window.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY }));
const enter = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const isShown = (element: HTMLElement) =>
  element.style.display !== "none" && element.style.opacity !== "0";

/** The test DOM only knows `:focus-visible` outside a shadow root. */
function matchFocusInShadowRoots() {
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    return selector === ":focus-visible"
      ? (this.getRootNode() as ShadowRoot).activeElement === this
      : matches.call(this, selector);
  });
}

it("builds the controller on a video", async () => {
  const { host } = addVideo();
  await start();

  const html = controllerOf(host)!.root.outerHTML;
  expect(html.replace(/ data-testid="[^"]*"/g, "").replace(/></g, ">\n<"))
    .toMatchInlineSnapshot(`
      "<div class="controller" data-memex-instagram-video-progress-controller="true" style="display: flex; left: 0px; top: 0px; height: 38px; opacity: 0; pointer-events: none;">
      <button type="button" class="mark" aria-label="Open Memex dashboard">
      <img class="mark-icon" src="extension://public/files/icons/memexIconOnly.svg" alt="" draggable="false">
      </button>
      <input type="range" class="position" min="0" step="0.01" aria-label="Video position" disabled="" max="0">
      <span class="time">0:00</span>
      <div class="setting">
      <button type="button" class="speed-button" aria-label="Playback speed 1x">1x</button>
      <div class="speed-panel" style="display: none;">
      <input type="range" class="speed-input" min="0.5" max="4" step="0.25" aria-label="Playback speed">
      <span class="speed-label">1x</span>
      </div>
      </div>
      <div class="setting">
      <button type="button" class="volume-button" aria-label="Video volume 100%">
      <span class="volume-icon" aria-hidden="true" style="mask-image: url(&quot;extension://public/files/icons/speakerOn.svg&quot;);">
      </span>
      </button>
      <div class="volume-panel" style="display: none;">
      <input type="range" class="volume-input" min="0" max="1" step="0.01" aria-label="Video volume">
      <button type="button" class="mute-button" aria-label="Always mute Instagram videos">Mute</button>
      </div>
      </div>
      </div>"
    `);
});

it("shows the controller only over a video that is large enough", async () => {
  const large = addVideo();
  const small = addVideo({ left: 10, top: 20, width: 219, height: 600 });
  const wide = addVideo({ left: 0, top: 0, width: 1000, height: 400 });
  const outside = addVideo({ left: 0, top: -600, width: 400, height: 600 });
  const shifted = addVideo({ left: 300, top: 0, width: 400, height: 400 });
  place(shifted.host, { left: 0, top: 0, width: 500, height: 400 });
  await start();
  const boxOf = ({ host }: { host: Element }) => {
    const { root } = controllerOf(host)!;
    const { left, top, width } = root.style;
    return [isShown(root), left, top, width];
  };

  expect(isShown(controllerOf(large.host)!.root)).toBe(false);
  point(10, 20);
  expect(boxOf(large)).toEqual([true, "10px", "552px", "380px"]);
  expect(boxOf(wide)).toEqual([true, "180px", "352px", "640px"]);
  expect(boxOf(small)[0]).toBe(false);
  expect(boxOf(outside)[0]).toBe(false);
  point(10, -1);
  expect(boxOf(outside)[0]).toBe(false);
  point(300, 20);
  expect(boxOf(shifted)).toEqual([true, "110px", "352px", "380px"]);
  point(9, 20);
  expect(boxOf(large)[0]).toBe(false);
  expect(boxOf(wide)[0]).toBe(true);
  window.dispatchEvent(new Event("blur"));
  expect(boxOf(wide)[0]).toBe(false);
});

it("stays open under the pointer and hides during a scroll", async () => {
  const { host } = addVideo();
  await start();
  const { root } = controllerOf(host)!;
  place(root, { left: 20, top: 580, width: 380, height: 60 });

  point(30, 630);
  expect(isShown(root)).toBe(false);
  point(30, 600);
  point(30, 630);
  expect(isShown(root)).toBe(true);
  point(30, 600);
  window.dispatchEvent(new Event("scroll"));
  expect(isShown(root)).toBe(false);
  point(31, 600);
  vi.advanceTimersByTime(219);
  expect(isShown(root)).toBe(false);
  window.dispatchEvent(new Event("scroll"));
  vi.advanceTimersByTime(219);
  expect(isShown(root)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(isShown(root)).toBe(true);
});

it("shows the controller and its panels on keyboard focus", async () => {
  matchFocusInShadowRoots();
  const { host } = addVideo();
  const small = addVideo({ left: 10, top: 20, width: 219, height: 600 });
  await start();
  const { root, mark, speedButton, speedInput, speedPanel, ...volume } =
    controllerOf(host)!;
  const { volumeButton, volumePanel } = volume;
  const shown = () => [root, speedPanel, volumePanel].map(isShown);
  // A hidden controller takes the focus. One for a small video does not.
  expect(root.style.display).toBe("flex");
  expect(controllerOf(small.host)!.root.style.display).toBe("none");

  mark.focus();
  expect(shown()).toEqual([true, false, false]);
  expect([root.style.left, root.style.top]).toEqual(["10px", "552px"]);
  speedButton.focus();
  expect(shown()).toEqual([true, true, false]);
  speedInput.focus();
  window.dispatchEvent(new Event("scroll"));
  expect(shown()).toEqual([true, true, false]);
  volumeButton.focus();
  expect(shown()).toEqual([true, false, true]);
  volumeButton.blur();
  expect(shown()).toEqual([false, false, false]);
});

it("seeks with the arrow keys and keeps them from Instagram", async () => {
  const { host, video, play } = addVideo();
  await start();
  const seen: string[] = [];
  host.addEventListener("keydown", (event) => seen.push(event.key));
  const { range } = controllerOf(host)!;
  const press = (key: string) =>
    range.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );

  play(8, 14);
  press("ArrowRight");
  expect([video.currentTime, range.value]).toEqual([13, "13"]);
  press("ArrowRight");
  expect(video.currentTime).toBe(14);
  press("ArrowLeft");
  expect(video.currentTime).toBe(9);
  for (const key of ["Tab", "Escape"]) press(key);
  expect(seen).toEqual(["Tab", "Escape"]);
});

it("shows the time and seeks", async () => {
  const { host, video, play } = addVideo();
  await start();
  const { range, time } = controllerOf(host)!;

  expect([range.disabled, range.max, time.textContent]).toEqual([
    true,
    "0",
    "0:00",
  ]);
  play(65.9, 3725);
  expect([range.disabled, range.max, range.value, time.textContent]).toEqual([
    false,
    "3725",
    "65.9",
    "1:05 / 1:02:05",
  ]);
  enter(range, "100");
  expect(video.currentTime).toBe(100);
  // A drag keeps its own position until the pointer goes up.
  play(5, 3725);
  expect(range.value).toBe("100");
  window.dispatchEvent(new Event("pointerup"));
  expect(range.value).toBe("5");
});

it("changes the speed within its limits", async () => {
  const { host, video } = addVideo();
  await start();
  const { speedButton, speedInput, speedPanel } = controllerOf(host)!;

  enter(speedInput, "1.75");
  expect(video.playbackRate).toBe(1.75);
  expect(speedButton.getAttribute("aria-label")).toBe("Playback speed 1.75x");
  video.playbackRate = 9;
  video.dispatchEvent(new Event("ratechange"));
  expect([
    speedButton.textContent,
    speedInput.value,
    speedPanel.textContent,
  ]).toEqual(["4x", "4", "4x"]);
});

it("opens one panel at a time and closes it after a delay", async () => {
  const { host } = addVideo();
  await start();
  point(20, 30);
  const { speedButton, speedPanel, volumeButton, volumePanel } =
    controllerOf(host)!;
  const move = (name: "mouseenter" | "mouseleave", element: HTMLElement) =>
    element.dispatchEvent(new Event(name));
  const shown = () => [isShown(speedPanel), isShown(volumePanel)];

  move("mouseenter", speedButton);
  expect(shown()).toEqual([true, false]);
  move("mouseenter", volumeButton);
  expect(shown()).toEqual([false, true]);
  move("mouseenter", speedPanel);
  expect(shown()).toEqual([true, false]);
  move("mouseenter", volumeButton);
  move("mouseleave", volumeButton);
  vi.advanceTimersByTime(499);
  move("mouseenter", volumePanel);
  vi.advanceTimersByTime(500);
  expect(shown()).toEqual([false, true]);
  move("mouseleave", volumePanel);
  expect(shown()).toEqual([false, false]);
  move("mouseenter", speedButton);
  move("mouseleave", speedButton);
  vi.advanceTimersByTime(500);
  expect(shown()).toEqual([false, false]);
});

it("keeps one mute setting for all the videos", async () => {
  const first = addVideo();
  const second = addVideo();
  second.video.muted = true;
  const { savedMuted } = await start({ muted: false });

  expect([first.video.muted, second.video.muted]).toEqual([false, false]);
  const { muteButton, volumeButton, volumeInput } = controllerOf(first.host)!;
  enter(volumeInput, "0.256");
  expect(first.video.volume).toBeCloseTo(0.26);
  expect(volumeButton.getAttribute("aria-label")).toBe("Video volume 26%");

  muteButton.click();
  await settle();
  expect([first.video.muted, second.video.muted]).toEqual([true, true]);
  expect(savedMuted).toEqual([true]);
  expect(muteButton.textContent).toBe("Unmute");
  expect(volumeButton.innerHTML).toContain("speakerOff.svg");
  // Instagram cannot change the setting of the reader.
  second.video.muted = false;
  second.video.dispatchEvent(new Event("volumechange"));
  expect(second.video.muted).toBe(true);

  const third = addVideo();
  await settle();
  vi.runAllTimers();
  expect(third.video.muted).toBe(true);
});

it("does not replace a new choice with the stored one", async () => {
  const { host, video } = addVideo();
  let load: (muted: boolean) => void = () => {};
  await start({ muted: new Promise((resolve) => (load = resolve)) });

  controllerOf(host)!.muteButton.click();
  load(false);
  await settle();

  expect(video.muted).toBe(true);
});

it("reports a setting that was not saved and saves the next one", async () => {
  const { host } = addVideo();
  const error = new Error("storage is full");
  const { reported, savedMuted } = await start({
    saveMuted: (muted) => (muted ? Promise.reject(error) : Promise.resolve()),
  });
  const { muteButton } = controllerOf(host)!;

  muteButton.click();
  muteButton.click();
  await settle();

  expect(savedMuted).toEqual([true, false]);
  expect(reported).toEqual([
    {
      type: "captureError",
      error,
      options: {
        context: "instagram:save-video-muted-preference",
        errorClass: "yellow",
      },
    },
  ]);
  expect(toasts).toEqual([
    { title: "Could not save your Instagram mute preference", type: "error" },
  ]);
});

it("opens the dashboard and hides its clicks from Instagram", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { host } = addVideo();
  await start();
  const seen: string[] = [];
  for (const name of ["click", "dblclick", "pointerdown", "dragstart"]) {
    host.addEventListener(name, () => seen.push(name));
  }
  const { mark, root } = controllerOf(host)!;
  const send = (target: Element, name: string) =>
    target.dispatchEvent(
      new Event(name, { bubbles: true, composed: true, cancelable: true }),
    );

  mark.click();
  send(root, "dblclick");
  send(root, "pointerdown");
  expect(send(root, "dragstart")).toBe(false);

  expect(seen).toEqual([]);
  expect(open.mock.calls).toEqual([
    [expect.stringMatching(/\/dashboard$/), "_blank", "noopener,noreferrer"],
  ]);
});

it("follows the videos of the page", async () => {
  await start();
  const { host, video } = addVideo();
  await settle();
  expect(controllerOf(host)).toBeNull();
  vi.runAllTimers();
  expect(controllerOf(host)).not.toBeNull();

  video.remove();
  await settle();
  vi.runAllTimers();
  expect(controllerOf(host)).toBeNull();
});

it("gives the styles of the page back after the last video", async () => {
  const { host } = addVideo();
  const second = document.createElement("video");
  host.append(second);
  place(second, frame);
  host.style.position = "static";
  host.style.setProperty("z-index", "auto", "important");
  await start();
  expect(host.style.position).toBe("relative");
  expect(host.style.isolation).toBe("isolate");

  second.remove();
  await settle();
  vi.runAllTimers();
  expect(host.style.position).toBe("relative");
  host.style.isolation = "auto";
  await unmount?.();
  unmount = undefined;

  expect(host.style.position).toBe("static");
  expect(host.style.getPropertyPriority("z-index")).toBe("important");
  // A later change of the page stays.
  expect(host.style.isolation).toBe("auto");
});

it("stops all its work when it goes away", async () => {
  const { host, video, play } = addVideo();
  await start();
  const { root, time } = controllerOf(host)!;
  addVideo();
  await settle();
  await unmount?.();
  unmount = undefined;
  vi.runAllTimers();
  point(20, 30);
  play(5, 10);
  const late = addVideo();
  await settle();
  vi.runAllTimers();

  expect(document.querySelectorAll("video")).toHaveLength(3);
  expect(controllerOf(host)).toBeNull();
  expect(controllerOf(late.host)).toBeNull();
  expect(isShown(root)).toBe(false);
  expect(time.textContent).toBe("0:00");
  expect(video.muted).toBe(false);
});
