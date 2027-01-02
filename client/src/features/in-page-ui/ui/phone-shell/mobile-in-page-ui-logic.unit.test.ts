// @vitest-environment happy-dom
import type { DetachedWindowAPI } from "happy-dom";
import { expect, it, onTestFinished } from "vitest";
import {
  MOBILE_BROWSER_NAVIGATION_STATE_MESSAGE_TYPE,
  MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT,
} from "@app/common/features/mobile-browser/types";
import type { MobilePageHelperChromeState } from "../page-helper/types";
import {
  getCurrentMobilePage,
  getMobilePageSavedState,
  MobileInPageUiLogic,
} from "./mobile-in-page-ui-logic";

declare const happyDOM: DetachedWindowAPI;

const saved = "https://getbootstrap.com/docs/5.3/getting-started/introduction/";
const linked = "https://getbootstrap.com/docs/5.3/getting-started/contents/";

async function setup() {
  const startUrl = window.location.href;
  onTestFinished(() => happyDOM.setURL(startUrl));
  happyDOM.setURL(saved);
  let push: (update: MobilePageHelperChromeState) => void;
  const logic = new MobileInPageUiLogic({
    browserWindow: window,
    initialInputs: { postMobileBridgeMessage: () => {} },
    chromeStateSource: {
      getSnapshot: () => ({}),
      subscribe(listener) {
        push = listener;
        return () => {};
      },
    },
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  return {
    logic,
    savedState: () => getMobilePageSavedState(logic.state),
    currentPage: () => getCurrentMobilePage(logic.state),
    title: () => logic.state.pushedTitle,
    push: (page: MobilePageHelperChromeState["page"], title?: string) =>
      push({ page, title }),
    navigate: (url: string) => {
      happyDOM.setURL(url);
      window.dispatchEvent(
        new CustomEvent(MOBILE_CONTENT_SCRIPT_NATIVE_MESSAGE_EVENT, {
          detail: {
            type: MOBILE_BROWSER_NAVIGATION_STATE_MESSAGE_TYPE,
            url,
            canGoBack: true,
            canGoForward: false,
          },
        }),
      );
    },
  };
}

it("clears page matches and resets library mode only when the reader navigates to another URL", async () => {
  const { logic, navigate } = await setup();
  const heading = document.createElement("h2");
  heading.textContent = "Quick start";
  document.body.append(heading);
  onTestFinished(() => heading.remove());

  navigate(saved);
  logic.openSearch();
  logic.setPageQuery("Quick start");
  navigate(saved);
  expect(logic.state.pageSearch).toEqual({
    query: "Quick start",
    current: 1,
    total: 1,
  });
  navigate(linked);
  expect(logic.state.pageSearch).toBeUndefined();
  logic.setPageQuery("Quick");
  expect(logic.state.pageSearch).toBeUndefined();

  logic.selectSearchMode("hybrid");
  navigate(linked);
  expect(logic.state.searchMode).toBe("hybrid");
  navigate(saved);
  expect(logic.state.searchMode).toBe("page");
  logic.openSearch();
  expect(logic.state.pageSearch).toEqual({ query: "", current: 0, total: 0 });
});

it("waits for the library of this account despite a replayed native save", async () => {
  const page = await setup();
  expect(page.savedState()).toBeNull();
  page.push({ url: saved, isSaved: false });
  window.dispatchEvent(
    new CustomEvent("memex-mobile-saved-url", { detail: { savedUrl: saved } }),
  );
  expect(page.savedState()).toBe(false);
  page.push({ url: saved, isSaved: true });
  page.navigate(saved.slice(0, -1) + "?utm_source=share#quick-start");
  expect(page.savedState()).toBe(true);
});

it("accepts an early lookup for the new document URL but discards a late reply for the previous one", async () => {
  const page = await setup();
  page.push({ url: saved, isSaved: true, hasNotes: true });
  happyDOM.setURL(linked);
  page.push({ url: linked, isSaved: false, hasNotes: false }, linked);
  page.push({ url: saved, isSaved: false, hasNotes: true }, saved);
  expect(page.savedState()).toBe(true);
  page.navigate(linked);
  expect(page.savedState()).toBe(false);

  page.push({ url: saved, isSaved: true, hasNotes: true }, saved);
  expect(page.savedState()).toBe(false);
  expect(page.currentPage()?.hasNotes).toBe(false);
  expect(page.title()).toBe(linked);
  page.navigate(saved);
  expect(page.currentPage()).toBeNull();
  expect(page.title()).toBeUndefined();
});

it("clears a pending title and indicators when the sidebar resets its scope", async () => {
  const page = await setup();
  happyDOM.setURL(linked);
  page.push({ url: linked, isSaved: true, hasNotes: true }, linked);
  page.push(null);
  page.navigate(linked);
  expect(page.currentPage()).toBeNull();
  expect(page.title()).toBeUndefined();
});
