import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { RedditContentScriptLogic } from "./reddit-content-script-logic";

const FEED_URL = "https://www.reddit.com/r/Supplements/";
const PERMALINK =
  "/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/";
const OTHER_PERMALINK =
  "/r/wallstreetbets/comments/1yt9xja/heres_what_anthropic_is_worth/";
const POST_URL = `https://www.reddit.com${PERMALINK}`;
/** The feed of today, and the feed whose bookmark Memex follows. */
const FEED = `
  <shreddit-post permalink="${PERMALINK}"></shreddit-post>
  <article data-testid="reddit-post">
    <a href="${POST_URL}">Post</a>
    <button data-testid="reddit-bookmark-button"></button>
  </article>`;

const getContainers = () => [
  ...(document
    .querySelector("shreddit-post")
    ?.shadowRoot?.querySelectorAll<HTMLElement>(
      ".memex-reddit-button-container",
    ) ?? []),
];
const getButton = () => getContainers()[0].shadowRoot!.querySelector("button")!;
const getLabel = () => getButton().getAttribute("aria-label");
const bookmark = () =>
  document
    .querySelector<HTMLElement>('[data-testid="reddit-bookmark-button"]')!
    .click();

/** An idle tab of Reddit, with one post in the feed. */
async function setupReddit() {
  const site = await setupStandbyPage({
    url: FEED_URL,
    html: FEED,
    // The runtime of the tests has only some of the classes of the browser.
    prepare: () => {
      for (const name of ["Element", "ShadowRoot"] as const) {
        vi.stubGlobal(name, window[name]);
      }
    },
  });
  await site.waitForAnswer();
  const row = document.createElement("div");
  row.dataset.testid = "action-row";
  row.append(document.createElement("button"));
  // The component of the post loads after the buttons of Memex.
  document
    .querySelector("shreddit-post")!
    .attachShadow({ mode: "open" })
    .append(row);
  await vi.waitFor(() => expect(getContainers()).toHaveLength(1), 5_000);
  expect(site.starts).toHaveLength(0);

  const createPageFromData = vi.fn().mockResolvedValue({ id: "row-1" });
  const captureError = vi.fn();
  const cacheEntities = vi.fn();
  const events = new EventEmitter<ExtUIEvent>();
  const received: ExtUIEvent[] = [];
  events.listen((event) => void received.push(event));
  return {
    ...site,
    row,
    captureError,
    cacheEntities,
    createPageFromData,
    received,
    notices: () =>
      received.flatMap((event) =>
        event.type === "showSaveNotification" ? [event.status] : [],
      ),
    /** The app is there. It gives its events after the start of the Logic. */
    startLogic: async () => {
      const logic = new RedditContentScriptLogic({
        document,
        readSaveAccount: createPageStateAccountReader(() => ({ id: "user-1" })),
        bgModules: {
          errorHandling: { events: { emitDetached: captureError } },
          pageInteractions: {
            createPageFromData,
            getContentInfoByExternalId: async () => ({ page: null }),
          },
        },
        redditHttp: {
          getPostDataByPermalink: () => Effect.succeed({ title: "A post" }),
        },
        siteButtons: site.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof RedditContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      await new Promise((resolve) => setTimeout(resolve));
      logic.attachEvents(events, { cacheEntities });
      return logic;
    },
  };
}

const SAVED = [
  [{ data: { title: "A post", url: POST_URL }, expectedUserId: "user-1" }],
];

it("shows its button at the start of the action row without an app", async () => {
  const { row, starts } = await setupReddit();
  expect(row.firstElementChild).toBe(getContainers()[0]);
  expect(getLabel()).toBe("Save to Memex");
  expect(getButton().type).toBe("button");
  expect(getButton().querySelector("img")!.src).toContain(
    "/public/files/icons/",
  );
  expect(starts).toHaveLength(0);
});

it("follows the theme of Reddit", async () => {
  await setupReddit();
  const [container] = getContainers();
  const lightLogo = getButton().querySelector("img")!.src;
  expect(container.classList.contains("dark")).toBe(true);
  document.documentElement.classList.add("theme-light");
  onTestFinished(() =>
    document.documentElement.classList.remove("theme-light"),
  );
  await vi.waitFor(() =>
    expect(container.classList.contains("dark")).toBe(false),
  );
  expect(getButton().querySelector("img")!.src).not.toBe(lightLogo);
});

it("loads the app when the pointer rests on the button", async () => {
  const site = await setupReddit();
  getButton().dispatchEvent(new Event("pointerenter"));
  getButton().dispatchEvent(new Event("pointerleave"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(site.starts).toHaveLength(0);
  getButton().dispatchEvent(new Event("pointerdown"));
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);

  await site.startLogic();
  expect(site.createPageFromData).not.toHaveBeenCalled();
  getButton().dispatchEvent(new Event("pointerdown"));
  expect(site.received).toEqual([{ type: "sidebarPreloadRequested" }]);
});

it("saves the post of a press from before the app once", async () => {
  const site = await setupReddit();
  const onRowClick = vi.fn();
  site.row.addEventListener("click", onRowClick);
  getButton().click();
  getButton().click();
  // Reddit opens the post at a click on the row.
  expect(onRowClick).not.toHaveBeenCalled();
  expect(getButton().querySelector('[role="status"]')).toBeTruthy();
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);

  // Reddit uses the element for another post before the app is there.
  document
    .querySelector("shreddit-post")!
    .setAttribute("permalink", OTHER_PERMALINK);
  await site.startLogic();
  await vi.waitFor(() => expect(site.notices()).toEqual(["saving", "success"]));
  expect(site.createPageFromData.mock.calls).toEqual(SAVED);
  expect(site.cacheEntities).toHaveBeenCalledExactlyOnceWith([{ id: "row-1" }]);
  // Nothing but the sidebar loads on Reddit.
  expect(site.received.map(({ type }) => type)).not.toContain("sidebarOpen");
  expect(getLabel()).toBe("Save to Memex");
});

it("shows that the post is saved", async () => {
  const site = await setupReddit();
  getButton().click();
  await site.startLogic();
  await vi.waitFor(() => expect(getLabel()).toBe("Saved to Memex!"));
  expect(getButton().disabled).toBe(true);
});

it("tells why a save failed, and saves at the next press", async () => {
  const site = await setupReddit();
  site.createPageFromData.mockRejectedValueOnce(new Error("offline"));
  getButton().click();
  await site.startLogic();
  await vi.waitFor(() => expect(getLabel()).toBe("offline"));
  expect(getButton().textContent).toBe("error");
  expect(site.captureError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      options: { context: "reddit:save-post", errorClass: "yellow" },
    }),
  );
  getButton().click();
  await vi.waitFor(() => expect(getLabel()).toBe("Saved to Memex!"));
  expect(site.starts).toHaveLength(1);
});

it("tells that the app failed to load, and saves at the next try", async () => {
  const site = await setupReddit();
  getButton().click();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(getLabel()).toBe("Error saving post"));
  expect(getNotice()?.textContent).toContain("Memex could not load.");
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.createPageFromData.mock.calls).toEqual(SAVED),
  );
});

it("does not save for an account that signs in after the press", async () => {
  const site = await setupReddit();
  getButton().click();
  bookmark();
  site.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "user-2" },
  } as never);
  expect(getLabel()).toBe("Error saving post");
  await site.startLogic();
  expect(site.createPageFromData).not.toHaveBeenCalled();
});

it("saves each bookmark from before the app", async () => {
  const site = await setupReddit();
  // Reddit can stop the click before it reaches the document.
  document
    .querySelector("article")!
    .addEventListener("click", (event) => event.stopPropagation());
  bookmark();
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
  document.querySelector("article")!.remove();
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.createPageFromData.mock.calls).toEqual(SAVED),
  );
  // The bookmark of Reddit shows no message of Memex, as before.
  expect(site.received).toEqual([]);
});

it("takes its buttons and listeners away", async () => {
  const site = await setupReddit();
  const button = getButton();
  site.remove();
  expect(getContainers()).toHaveLength(0);
  document.body.append(document.createElement("div"));
  button.dispatchEvent(new Event("pointerdown"));
  bookmark();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(getContainers()).toHaveLength(0);
  expect(site.starts).toHaveLength(0);
});
