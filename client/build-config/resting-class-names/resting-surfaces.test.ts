import { beforeEach, expect, it, vi } from "vitest";
import { REACT_ROOTS } from "@/features/in-page-ui/ui/youtube-injections/constants";
import { setupShellPage } from "../../touchpoints/extension/test-site-shell-page";
import {
  countMergedClassNames,
  expectNoClassTables,
  forgetClassNames,
} from "./test-class-names";

vi.mock(
  "@/features/core/ui/coss/lib/utils",
  () => import("./test-class-names"),
);
// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

beforeEach(forgetClassNames);

const waitForElement = (find: () => Element | null | undefined) =>
  vi.waitFor(
    () => {
      const element = find();
      if (!element) throw new Error("The page does not show the part");
      return element;
    },
    { timeout: 10_000 },
  );

it("knows the bar of a YouTube video, its tooltips and its timeline", async () => {
  const shell = await setupShellPage({
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    html: '<div id="player"><video></video><div class="ytp-left-controls"></div></div>',
    prepare: async () => {
      vi.stubGlobal("HTMLVideoElement", window.HTMLVideoElement);
    },
  });
  await shell.findTrigger();
  const root = () =>
    document.getElementById(REACT_ROOTS.youtubeInterface)?.shadowRoot;
  const button = await waitForElement(() =>
    root()?.querySelector('[data-action-id="youtube-summarize"]'),
  );
  expectNoClassTables();

  const atRest = countMergedClassNames();
  button.dispatchEvent(
    new PointerEvent("pointerover", {
      bubbles: true,
      composed: true,
      pointerType: "mouse",
    }),
  );
  await waitForElement(() =>
    root()?.querySelector('[aria-label="Video timeline"]'),
  );
  expect(countMergedClassNames()).toBeGreaterThan(atRest);
  expectNoClassTables();
}, 30_000);

it("knows the corner button and the button of a Reddit post", async () => {
  const shell = await setupShellPage({
    url: "https://www.reddit.com/r/Supplements/",
    prepare: async ({ modules }) => {
      // The background of the test has no tab that it could ask.
      vi.spyOn(
        modules.webExtension.remoteInterface,
        "notifyWhenCustomElementDefined",
      ).mockResolvedValue(undefined);
      // The structure of a public feed on 2026-12-25.
      const post = document.createElement("shreddit-post");
      post.setAttribute(
        "permalink",
        "/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/",
      );
      const row = document.createElement("div");
      row.dataset.testid = "action-row";
      post.attachShadow({ mode: "open" }).append(row);
      document.body.append(post);
    },
  });
  await shell.findTrigger();
  await waitForElement(() => {
    const button = document
      .querySelector("shreddit-post")
      ?.shadowRoot?.querySelector(
        '[data-testid="action-row"]',
      )?.firstElementChild;
    return (button?.shadowRoot ?? button)?.querySelector("button");
  });
  expect(countMergedClassNames()).toBeGreaterThan(0);
  expectNoClassTables();
}, 30_000);
