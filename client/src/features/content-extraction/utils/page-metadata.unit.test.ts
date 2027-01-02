// @vitest-environment happy-dom
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, expect, it } from "vitest";
import { getPageMetadata } from "./page-metadata";

const FIRST = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const SECOND = "https://www.youtube.com/watch?v=bbbbbbbbbbb";

const setAddress = (url: string) =>
  (window as typeof window & { happyDOM: DetachedWindowAPI }).happyDOM.setURL(
    url,
  );

function showVideo(id: string, name: string) {
  document.title = `${name} - YouTube`;
  document.body.innerHTML = `<ytd-app><ytd-watch-metadata video-id="${id}"><h1>${name}</h1><div id="attributed-snippet-text">About ${name}</div></ytd-watch-metadata></ytd-app>`;
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  setAddress("about:blank");
});

it("reads nothing of the first video for the next one, whose meta tags YouTube does not write", () => {
  setAddress(FIRST);
  document.head.innerHTML = `<link rel="canonical" href="${FIRST}"><meta name="description" content="About First"><meta itemprop="datePublished" content="2023-03-29T11:32:05-07:00"><meta property="og:image" content="https://i.ytimg.com/first.jpg">`;
  showVideo("aaaaaaaaaaa", "First");
  expect(getPageMetadata(document)).toMatchObject({
    url: FIRST,
    title: "First - YouTube",
    description: "About First",
    published_at: Date.parse("2023-03-29T11:32:05-07:00"),
    image_url: "https://i.ytimg.com/first.jpg",
  });

  setAddress(SECOND);
  const loading = getPageMetadata(document);
  expect(loading).toMatchObject({ url: SECOND, title: "" });
  expect(JSON.stringify(loading)).not.toContain("First");

  showVideo("bbbbbbbbbbb", "Second");
  const shown = getPageMetadata(document);
  expect(shown).toMatchObject({
    url: SECOND,
    title: "Second - YouTube",
    description: "About Second",
  });
  expect(shown.published_at).toBeUndefined();
  expect(shown.image_url).toBeUndefined();
});

it.each(["property", "name"])(
  "sees a public page by its Open Graph tags with the %s attribute",
  (attribute) => {
    setAddress("https://example.com/docs/status");
    document.head.innerHTML = `<meta ${attribute}="og:title" content="Status">`;
    expect(getPageMetadata(document).public_web_scope).toBe(
      "shared-public-web",
    );
  },
);
