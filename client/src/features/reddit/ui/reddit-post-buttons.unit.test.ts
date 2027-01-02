// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://www.reddit.com/r/books/" }
import { afterEach, describe, expect, it, vi } from "vitest";
import { REDDIT_BUTTON_CONTAINER_CLASS } from "../utils/reddit-page-elements";
import { RedditPostButtons } from "./reddit-post-buttons";

// Addresses of public posts, and the element structure of a public feed on
// 2026-12-25: a post holds its action row in its own shadow root.
const BOOK_POST =
  "/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/";
const OTHER_POST =
  "/r/wallstreetbets/comments/1yt9xja/heres_what_anthropic_is_worth/";
const FULL_SCAN_INTERVAL_MS = 3_000;

function createPage() {
  const posts = new Set<{ permalink: string; container: HTMLElement }>();
  const buttons = new RedditPostButtons((permalink) => {
    const container = document.createElement("div");
    container.className = REDDIT_BUTTON_CONTAINER_CLASS;
    const post = { permalink, container };
    posts.add(post);
    return {
      container,
      remove: () => {
        posts.delete(post);
        container.remove();
      },
    };
  });
  return { buttons, posts: () => [...posts] };
}

type Page = ReturnType<typeof createPage>;

function element(
  tagName: string,
  attributes: Record<string, string> = {},
  children: Element[] = [],
): HTMLElement {
  const el = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    el.setAttribute(name, value);
  }
  el.append(...children);
  return el;
}

const actionRow = () => element("div", { "data-testid": "action-row" });

function addShadowRoot(host: Element, children: Element[]): void {
  host.attachShadow({ mode: "open" }).append(...children);
}

function feedPost(permalink: string, row: Element = actionRow()): HTMLElement {
  const post = element("shreddit-post", { permalink });
  addShadowRoot(post, [element("rpl-action-bar", {}, [row])]);
  return post;
}

const containersIn = (root: Element | ShadowRoot | null) => [
  ...(root?.querySelectorAll(".memex-reddit-button-container") ?? []),
];

const twoFrames = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );

/** Longer than the pause before the next look at the posts that wait. */
const nextPostCheck = async () => {
  await new Promise((resolve) => setTimeout(resolve, 350));
  await twoFrames();
};

let openedPage: Page | null = null;

async function openPage(...elements: Element[]) {
  document.body.append(...elements);
  const page = createPage();
  openedPage = page;
  page.buttons.start();
  await twoFrames();
  return page;
}

const permalinks = (page: Page) => page.posts().map((post) => post.permalink);

afterEach(() => {
  openedPage?.buttons.stop();
  openedPage = null;
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/r/books/");
  vi.useRealTimers();
});

describe("Reddit post buttons", () => {
  it("gives each post one button at the start of its action row and none to comments", async () => {
    const row = actionRow();
    row.append(element("button"));
    const comment = element("shreddit-comment", {}, [
      element("div", { slot: "actionRow", "data-testid": "action-row" }),
    ]);
    const page = await openPage(feedPost(BOOK_POST, row), comment);

    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(row.firstElementChild).toBe(page.posts()[0].container);
    expect(containersIn(comment)).toHaveLength(0);

    document.body.append(feedPost(OTHER_POST));
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST, OTHER_POST]);
  });

  it("gives a post one button when it has nested action rows", async () => {
    const inner = actionRow();
    const outer = element("div", { slot: "actionRow" }, [inner]);
    const page = await openPage(feedPost(BOOK_POST, outer));

    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(containersIn(inner)).toHaveLength(0);
  });

  it("does not read existing posts again when unrelated content arrives", async () => {
    const existing = feedPost(BOOK_POST);
    const { shadowRoot } = existing;
    let reads = 0;
    Object.defineProperty(existing, "shadowRoot", {
      get: () => {
        reads += 1;
        return shadowRoot;
      },
    });
    const page = await openPage(existing);
    expect(reads).toBeGreaterThan(0);

    reads = 0;
    document.body.append(element("div"), feedPost(OTHER_POST));
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST, OTHER_POST]);
    expect(reads).toBe(0);
  });
});

describe("Reddit content that changes after it was added", () => {
  it("no longer looks at a post when its component has no shadow root", async () => {
    vi.useFakeTimers();
    const post = element("shreddit-post", { permalink: BOOK_POST });
    let isDefined = false;
    Object.defineProperty(post, "matches", {
      value: (selector: string) =>
        selector === ":defined"
          ? isDefined
          : HTMLElement.prototype.matches.call(post, selector),
    });
    document.body.append(post);
    openedPage = createPage();
    openedPage.buttons.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(1);

    isDefined = true;
    await vi.advanceTimersByTimeAsync(FULL_SCAN_INTERVAL_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("finds a post whose shadow root arrives with its component", async () => {
    const post = element("shreddit-post", { permalink: BOOK_POST });
    const page = await openPage(post);
    expect(page.posts()).toEqual([]);

    addShadowRoot(post, [actionRow()]);
    await nextPostCheck();
    expect(permalinks(page)).toEqual([BOOK_POST]);
  });

  it("finds a shadow root that no event reports soon after the page changes", async () => {
    vi.useFakeTimers();
    const host = element("rpl-action-bar");
    document.body.append(
      element("shreddit-post", { permalink: BOOK_POST }, [host]),
    );
    const page = createPage();
    openedPage = page;
    page.buttons.start();
    await vi.advanceTimersByTimeAsync(100);

    addShadowRoot(host, [actionRow()]);
    document.body.append(element("div"));
    await vi.advanceTimersByTimeAsync(FULL_SCAN_INTERVAL_MS + 100);
    expect(permalinks(page)).toEqual([BOOK_POST]);

    // The page is idle now, so nothing may keep running.
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["slot", "actionRow"],
    ["data-testid", "action-row"],
    ["data-testid", "seeker-post-info-row"],
    ["data-test-id", "seeker-post-info-row"],
  ])("finds a row that gets %s=%s later", async (name, value) => {
    const row = element("div");
    const page = await openPage(feedPost(BOOK_POST, row));
    expect(page.posts()).toEqual([]);

    row.setAttribute(name, value);
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
  });

  it.each(["permalink", "content-href"])(
    "finds a post that gets its %s later",
    async (name) => {
      const post = element("shreddit-post");
      addShadowRoot(post, [actionRow()]);
      const page = await openPage(post);
      expect(page.posts()).toEqual([]);

      post.setAttribute(name, BOOK_POST);
      await twoFrames();
      expect(permalinks(page)).toEqual([BOOK_POST]);
    },
  );

  it("finds an action row that is added inside an existing post", async () => {
    const post = element("shreddit-post", { permalink: BOOK_POST });
    addShadowRoot(post, [element("div")]);
    const page = await openPage(post);

    post.shadowRoot!.firstElementChild!.append(actionRow());
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
  });

  it("finds an action row when a post is added around it", async () => {
    const row = actionRow();
    const page = await openPage(row);
    expect(page.posts()).toEqual([]);

    const post = element("shreddit-post", { permalink: BOOK_POST });
    row.replaceWith(post);
    post.append(row);
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
  });

  it("uses the info row when it is there before the action row", async () => {
    const infoRow = element("div", { "data-testid": "seeker-post-info-row" });
    const post = element("shreddit-post", { permalink: BOOK_POST }, [infoRow]);
    const page = await openPage(post);
    expect(infoRow.firstElementChild).toBe(page.posts()[0].container);

    addShadowRoot(post, [actionRow()]);
    await nextPostCheck();
    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(containersIn(post.shadowRoot)).toHaveLength(0);
  });

  it("keeps the one button when the info row arrives after the action row", async () => {
    const post = feedPost(BOOK_POST);
    const page = await openPage(post);
    const [button] = page.posts();

    post.append(element("div", { "data-testid": "seeker-post-info-row" }));
    await twoFrames();
    expect(page.posts()).toEqual([button]);
    expect(containersIn(post)).toHaveLength(0);
  });
});

describe("Reddit posts that leave, move or change", () => {
  it("forgets a removed post and gives it a new button when Reddit puts it back", async () => {
    const post = feedPost(BOOK_POST);
    const page = await openPage(post);
    const [{ container }] = page.posts();

    post.remove();
    await twoFrames();
    expect(page.posts()).toEqual([]);
    expect(containersIn(post.shadowRoot)).toHaveLength(0);

    document.body.append(post);
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(page.posts()[0].container).not.toBe(container);
    expect(containersIn(post.shadowRoot)).toEqual([page.posts()[0].container]);
  });

  it("keeps the same button when Reddit moves a post", async () => {
    const post = feedPost(BOOK_POST);
    const feed = element("shreddit-feed");
    const page = await openPage(post, feed);
    const before = page.posts();

    feed.append(post);
    await twoFrames();
    expect(page.posts()).toEqual(before);
    expect(containersIn(post.shadowRoot)).toHaveLength(1);
  });

  it("puts the button back when Reddit clears or replaces the action row", async () => {
    const post = feedPost(BOOK_POST);
    const page = await openPage(post);
    const bar = post.shadowRoot!.firstElementChild!;

    bar.firstElementChild!.replaceChildren();
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(containersIn(post.shadowRoot)).toHaveLength(1);

    bar.replaceChildren(actionRow());
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
    expect(containersIn(post.shadowRoot)).toHaveLength(1);
  });

  it("saves the new post when Reddit reuses a post element", async () => {
    const post = feedPost(BOOK_POST);
    const page = await openPage(post);

    post.setAttribute("permalink", OTHER_POST);
    await twoFrames();
    expect(permalinks(page)).toEqual([OTHER_POST]);
    expect(containersIn(post.shadowRoot)).toEqual([page.posts()[0].container]);
  });

  it("follows a navigation inside the page for a row without a post", async () => {
    const page = await openPage(actionRow());
    expect(page.posts()).toEqual([]);

    window.history.pushState(null, "", BOOK_POST);
    document.body.append(element("div"));
    await twoFrames();
    expect(permalinks(page)).toEqual(["/r/Supplements/comments/1n7e3n9"]);
  });

  it("finds a post among more changes than it keeps for one scan", async () => {
    const page = await openPage();

    for (let i = 0; i < 5_001; i += 1) document.body.append(element("i"));
    document.body.append(feedPost(BOOK_POST));
    await twoFrames();
    expect(permalinks(page)).toEqual([BOOK_POST]);
  });

  it("leaves nothing after a stop, and a new start finds each post again", async () => {
    const post = feedPost(BOOK_POST);
    const page = await openPage(post);

    page.buttons.stop();
    document.body.append(feedPost(OTHER_POST));
    await twoFrames();
    expect(page.posts()).toEqual([]);
    expect(containersIn(post.shadowRoot)).toHaveLength(0);

    const nextPage = createPage();
    openedPage = nextPage;
    nextPage.buttons.start();
    await twoFrames();
    expect(permalinks(nextPage)).toEqual([BOOK_POST, OTHER_POST]);
  });
});
