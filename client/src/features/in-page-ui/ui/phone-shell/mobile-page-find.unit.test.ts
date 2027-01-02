// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { MobilePageFind } from "./mobile-page-find";

// Article excerpts from the reported Wikipedia page, "Twisted Christian".
function findOnPage(
  markup: string,
  onRefresh?: ConstructorParameters<typeof MobilePageFind>[1],
) {
  const article = document.createElement("article");
  article.innerHTML = markup;
  // happy-dom leaves the default display of inline elements empty.
  for (const element of article.querySelectorAll<HTMLElement>("mark, i, sup")) {
    element.style.display = "inline";
  }
  document.body.append(article);
  const find = new MobilePageFind(document, onRefresh);
  onTestFinished(() => {
    find.dispose();
    document.getSelection()?.removeAllRanges();
    article.remove();
  });
  return { article, find };
}

it("matches across saved highlights and literal punctuation without replacing the reader's selection", () => {
  const { article, find } = findOnPage(`
    <p>meme, <mark>and it</mark>
      parodies</p>
    <p>the film <i>The Exorcist</i>.<sup>[1]</sup><sup>[2]</sup></p>
  `);
  const original = article.innerHTML;
  const selection = document.getSelection();
  const range = document.createRange();
  range.selectNodeContents(article.querySelector("i")!);
  selection?.addRange(range);

  expect(find.search("MEME, and it parodies")).toEqual({
    current: 1,
    total: 1,
  });
  expect(find.search("[1][2]")).toEqual({ current: 1, total: 1 });
  expect(find.search("parodies the film")).toEqual({ current: 0, total: 0 });
  expect(selection?.toString()).toBe("The Exorcist");
  expect(article.innerHTML).toBe(original);
});

it("cycles through visible article matches only and forgets the position on clear", () => {
  const { find } = findOnPage(`
    <p>animated television series <i>South Park</i></p>
    <p>is brought to South Park Elementary</p>
    <p hidden>South Park</p>
    <p style="display:none">South Park</p>
    <p aria-hidden="true">South Park</p>
    <textarea>South Park</textarea>
    <select><option>South Park</option></select>
    <div contenteditable="true">South Park</div>
  `);
  expect(find.search("South Park")).toEqual({ current: 1, total: 2 });
  expect(find.move(-1)).toEqual({ current: 2, total: 2 });
  expect(find.move(1)).toEqual({ current: 1, total: 2 });
  expect(find.move(1)).toEqual({ current: 2, total: 2 });
  expect(find.search("")).toEqual({ current: 0, total: 0 });
  expect(find.move(1)).toEqual({ current: 0, total: 0 });
  expect(find.search("South Park")).toEqual({ current: 1, total: 2 });
});

it("reveals a match inside a scrollable article without moving the page", () => {
  const { article, find } = findOnPage("<p>the film <i>The Exorcist</i></p>");
  article.style.overflowY = "auto";
  const pane = new DOMRect(0, 150, 360, 200);
  Object.defineProperties(article, {
    clientHeight: { value: pane.height },
    scrollHeight: { value: 1300 },
  });
  article.getBoundingClientRect = () => pane;
  const matchRect = () => new DOMRect(20, 1080 - article.scrollTop, 90, 20);
  const geometry = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockImplementation(matchRect);
  onTestFinished(() => geometry.mockRestore());
  const pagePosition = window.scrollY;

  expect(find.search("The Exorcist")).toEqual({ current: 1, total: 1 });
  expect(matchRect().top).toBeGreaterThanOrEqual(pane.top);
  expect(matchRect().bottom).toBeLessThanOrEqual(pane.bottom);
  expect(window.scrollY).toBe(pagePosition);
});

it("recounts visible matches as sections expand and collapse without text changes", async () => {
  let total = 0;
  const { article, find } = findOnPage(
    `<style>.collapsed { display: none }</style>
     <p>South Park</p><p hidden>South Park Elementary</p>`,
    (result) => {
      total = result.total;
    },
  );
  expect(find.search("South Park")).toEqual({ current: 1, total: 1 });
  const section = article.querySelector<HTMLElement>("[hidden]")!;
  section.hidden = false;
  await expect.poll(() => total).toBe(2);
  section.classList.add("collapsed");
  await expect.poll(() => total).toBe(1);
  section.classList.remove("collapsed");
  expect(find.move(1)).toEqual({ current: 2, total: 2 });
});

it("counts the text of a disclosure only while it is open", async () => {
  let total = 0;
  const { article, find } = findOnPage(
    `<p>South Park</p>
     <details><summary>South Park</summary>South Park Elementary</details>`,
    (result) => {
      total = result.total;
    },
  );
  expect(find.search("South Park")).toEqual({ current: 1, total: 2 });
  const details = article.querySelector("details")!;
  details.open = true;
  await expect.poll(() => total).toBe(3);
  details.open = false;
  await expect.poll(() => total).toBe(2);
});

it("recounts replaced article text before moving to the next match", () => {
  const { article, find } = findOnPage("<p>South Park and South Park</p>");
  expect(find.search("South Park")).toEqual({ current: 1, total: 2 });
  article.textContent = "South Park Elementary";
  expect(find.move(1)).toEqual({ current: 1, total: 1 });
  article.textContent = "The Exorcist";
  expect(find.move(-1)).toEqual({ current: 0, total: 0 });
});
