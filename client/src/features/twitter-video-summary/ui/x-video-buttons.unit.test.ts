import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { XVideoSummaryContentScriptLogic } from "./x-video-summary-content-script-logic";
import {
  buttons,
  click,
  player,
  setTime,
  status,
} from "./x-video-summary-content-script-logic-test-fixtures";

const PAGE = `<article>${status(11)}${player()}</article>`.replace(
  "<circle/><path/>",
  "<circle></circle><path></path>",
);
const getVideo = () => document.querySelector("video")!;

/** An idle tab of X, with the button of the video and nothing else of Memex. */
async function setupSite({ html = PAGE }: { html?: string } = {}) {
  const site = await setupStandbyPage({
    url: "https://x.com/home",
    html,
    // The runtime of the tests has only some of the classes of the browser.
    prepare: () => {
      for (const name of [
        "Element",
        "HTMLButtonElement",
        "getComputedStyle",
      ] as const) {
        vi.stubGlobal(name, window[name]);
      }
    },
  });
  await site.waitForAnswer();
  await vi.waitFor(() => expect(buttons()).toHaveLength(1));
  expect(site.starts).toHaveLength(0);
  const events = new EventEmitter<ExtUIEvent>();
  const emitted: ExtUIEvent[] = [];
  events.listen((event) => void emitted.push(event));
  return {
    ...site,
    emitted,
    /** The app is there, and starts the Logic of the site. */
    startLogic: async () => {
      const logic = new XVideoSummaryContentScriptLogic({
        document,
        webExtAPIs: chrome,
        bgModules: {},
        assetService: { fetchSvg: () => Effect.never },
        siteButtons: site.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof XVideoSummaryContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return logic;
    },
    attach: (logic: XVideoSummaryContentScriptLogic) =>
      logic.attachEvents(events, {
        getUserId: () => "reader",
        getHighlightColor: () => undefined,
        cacheEntities: () => {},
        // The sidebar of the browser finds the post itself.
        isPageHelper: true,
      }),
  };
}

it("shows the button beside each player without an app", async () => {
  const { starts } = await setupSite();
  const [button] = buttons();
  expect(button.previousElementSibling?.id).toBe("play");
  expect(button.getAttribute("aria-label")).toBe("Memex video actions");
  expect(button.querySelector("img")?.src).toBeTruthy();
  document.body.insertAdjacentHTML("beforeend", PAGE);
  await vi.waitFor(() => expect(buttons()).toHaveLength(2));
  expect(starts).toHaveLength(0);
});

it.each(["pointerdown", "focusin"])("loads the app at a %s", async (type) => {
  const { starts } = await setupSite();
  buttons()[0].dispatchEvent(new Event(type));
  expect(starts).toMatchObject([{ app: "site-shell" }]);
});

it("loads the app when the pointer rests on the button, and not when it passes", async () => {
  const { starts } = await setupSite();
  const [button] = buttons();
  button.dispatchEvent(new Event("pointerenter"));
  button.dispatchEvent(new Event("pointerleave"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(starts).toHaveLength(0);
  button.dispatchEvent(new Event("pointerenter"));
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("opens one menu for the presses from before the app, at the time of the last", async () => {
  const site = await setupSite();
  const [button] = buttons();
  setTime(getVideo(), 12);
  expect(click(button).defaultPrevented).toBe(true);
  setTime(getVideo(), 14);
  click(button);
  setTime(getVideo(), 90);
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
  expect(button.getAttribute("aria-busy")).toBe("true");

  const logic = await site.startLogic();
  site.showUi();
  expect(site.emitted).toEqual([]);
  expect(button.getAttribute("aria-busy")).toBe("true");
  // The events of the app can come after the Logic.
  site.attach(logic);
  expect(button.hasAttribute("aria-busy")).toBe(false);
  expect(site.emitted).toEqual([
    { type: "sidebarPreloadRequested" },
    {
      type: "videoActionMenuRequested",
      targetElement: button,
      video: getVideo(),
      startTime: 14,
    },
  ]);
  expect(buttons()).toEqual([button]);

  click(button);
  expect(site.emitted).toHaveLength(3);
  expect(site.starts).toHaveLength(1);
});

it("opens the menu at the new button when X drew the controls again", async () => {
  const site = await setupSite();
  const [button] = buttons();
  click(button);
  const controls = button.parentElement!;
  controls.outerHTML = controls.outerHTML.replace(button.outerHTML, "");
  await vi.waitFor(() => expect(buttons()).toHaveLength(1));
  expect(buttons()[0]).not.toBe(button);
  site.attach(await site.startLogic());
  expect(site.emitted.at(-1)).toMatchObject({
    type: "videoActionMenuRequested",
    targetElement: buttons()[0],
  });
});

it("opens the summary of the post for a press with Shift", async () => {
  const site = await setupSite();
  click(buttons()[0], true);
  site.attach(await site.startLogic());
  expect(site.emitted.at(-1)).toEqual({
    type: "sidebarOpen",
    tab: "summarize",
    postReference: { url: "https://x.com/writer/status/11" },
  });
});

it("tells that the app failed to load, and opens the menu at the next try", async () => {
  const site = await setupSite();
  click(buttons()[0]);
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(getNotice()?.textContent).toContain("Memex could not load."),
  );
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  site.attach(await site.startLogic());
  expect(site.emitted.at(-1)).toMatchObject({
    type: "videoActionMenuRequested",
  });
});

it("takes the buttons away with the standby", async () => {
  const site = await setupSite();
  site.remove();
  expect(document.body.innerHTML).toBe(PAGE);
});

it("takes the buttons away with the Logic that answers them", async () => {
  const site = await setupSite();
  click(buttons()[0]);
  const logic = await site.startLogic();
  site.showUi();
  await logic.cleanup();
  expect(document.body.innerHTML).toBe(PAGE);
});

it("replaces the button that a script from before an update left", async () => {
  await setupSite({
    html: PAGE.replace(
      "</button>",
      '</button><button class="memex-x-video-summary-button">Old</button>',
    ),
  });
  expect(buttons()[0].textContent).not.toContain("Old");
});
