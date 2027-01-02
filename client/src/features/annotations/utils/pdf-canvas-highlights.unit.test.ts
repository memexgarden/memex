// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import type { HighlightElement } from "./highlighter";
import { drawHighlightsAbovePDFCanvas } from "./pdf-canvas-highlights";

/** A page as PDF.js draws it, with a highlighted text in its text layer. */
function setupPdfPage() {
  const page = document.createElement("div");
  page.className = "page";
  page.innerHTML =
    '<div class="canvasWrapper"><canvas></canvas></div><div class="textLayer"><mark></mark></div>';
  document.body.append(page);
  onTestFinished(() => page.remove());
  const mark = page.querySelector("mark") as HTMLElement as HighlightElement;
  /** PDF.js empties a page that it draws again, except for the text layer. */
  const drawAgain = async () => {
    page
      .querySelectorAll(":scope > :not(.textLayer)")
      .forEach((child) => child.remove());
    const wrapper = document.createElement("div");
    wrapper.className = "canvasWrapper";
    page.prepend(wrapper);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    mark,
    drawAgain,
    getShapes: () => [...page.querySelectorAll(".memex-highlight-layer rect")],
  };
}

it("keeps the highlights of a page that PDF.js draws again", async () => {
  const { mark, drawAgain, getShapes } = setupPdfPage();
  drawHighlightsAbovePDFCanvas([mark]);
  expect(getShapes()).toEqual([mark.svgHighlight]);

  await drawAgain();
  expect(getShapes()).toEqual([mark.svgHighlight]);
  await drawAgain();
  expect(getShapes()).toEqual([mark.svgHighlight]);
});

it("does not bring back highlights that are gone", async () => {
  const { mark, drawAgain, getShapes } = setupPdfPage();
  drawHighlightsAbovePDFCanvas([mark]);

  mark.svgHighlight?.remove();
  mark.remove();
  await drawAgain();
  expect(getShapes()).toEqual([]);
});
