import classnames from "classnames";
import type { HighlightElement } from "./highlighter";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/**
 * Return the PDF page and canvas under the highlight, with the content
 * dimensions and offsets from the page border.
 *
 * Returns `null` if the highlight is not above a PDF canvas.
 */
function getPDFPageHighlightGeometry(highlightEl: HighlightElement): {
  canvasEl: HTMLCanvasElement;
  contentHeight: number;
  contentLeft: number;
  contentTop: number;
  contentWidth: number;
  pageEl: HTMLElement;
} | null {
  // This code assumes that PDF.js renders pages with a structure like:
  //
  // <div class="page">
  //   <div class="canvasWrapper">
  //     <canvas></canvas> <!-- The rendered PDF page -->
  //   </div>
  //   <div class="textLayer">
  //      <!-- Transparent text layer with text spans used to enable text selection -->
  //   </div>
  // </div>
  //
  // It also assumes that the `highlightEl` element is somewhere under
  // the `.textLayer` div.

  const pageEl = highlightEl.closest(".page");
  if (!pageEl) {
    return null;
  }

  const canvasEl =
    pageEl.querySelector(".canvasWrapper > canvas") ??
    pageEl.querySelector(":scope > canvas");
  if (!canvasEl) {
    return null;
  }

  const pageStyle = getComputedStyle(pageEl);
  const borderLeft = Number.parseFloat(pageStyle.borderLeftWidth) || 0;
  const borderTop = Number.parseFloat(pageStyle.borderTopWidth) || 0;
  const contentWidth =
    (canvasEl as HTMLCanvasElement).getBoundingClientRect().width ||
    pageEl.clientWidth;
  const contentHeight =
    (canvasEl as HTMLCanvasElement).getBoundingClientRect().height ||
    pageEl.clientHeight;

  return {
    canvasEl: canvasEl as HTMLCanvasElement,
    contentHeight,
    contentLeft: borderLeft,
    contentTop: borderTop,
    contentWidth,
    pageEl: pageEl as HTMLElement,
  };
}

const drawnHighlights = new WeakMap<SVGSVGElement, Set<HighlightElement>>();

/**
 * PDF.js empties a page that it draws again, but its text layer stays. The
 * highlights in there still count as shown, so nothing else would draw their
 * shapes again. The shapes have relative sizes, and only the layer is resized.
 */
function keepLayerOnPage(layer: SVGSVGElement, pageEl: HTMLElement): void {
  const highlights = new Set<HighlightElement>();
  drawnHighlights.set(layer, highlights);
  const observer = new MutationObserver(() => {
    if (layer.isConnected) return;
    for (const highlight of highlights) {
      if (highlight.isConnected && highlight.svgHighlight?.isConnected !== true)
        continue;
      highlight.svgHighlight?.remove();
      highlights.delete(highlight);
    }
    if (highlights.size === 0 || layer.childElementCount === 0) {
      observer.disconnect();
      return;
    }
    layer.style.width = `${pageEl.clientWidth}px`;
    layer.style.height = `${pageEl.clientHeight}px`;
    pageEl.appendChild(layer);
  });
  observer.observe(pageEl, { childList: true });
}

/**
 * Draw highlights in an SVG layer overlaid on top of a PDF.js canvas.
 *
 * The created SVG elements are stored in the `svgHighlight` property of
 * each `HighlightElement`.
 *
 * @param highlightEls -
 *   An element that wraps the highlighted text in the transparent text layer
 *   above the PDF.
 * @param [cssClass] - CSS class(es) to add to the SVG highlight elements
 */
export function drawHighlightsAbovePDFCanvas(
  highlightEls: HighlightElement[],
  cssClass?: string,
) {
  if (highlightEls.length === 0) {
    return;
  }

  // Get the PDF page containing the highlight. We assume all highlights are on
  // the same page.
  const geometry = getPDFPageHighlightGeometry(highlightEls[0]);
  if (!geometry) {
    return;
  }

  const { contentHeight, contentLeft, contentTop, contentWidth, pageEl } =
    geometry;
  let svgHighlightLayer = pageEl.querySelector(
    ".memex-highlight-layer",
  ) as SVGSVGElement | null;

  if (!svgHighlightLayer) {
    // Create SVG layer. This must be in the same stacking context as
    // the canvas so that CSS `mix-blend-mode` can be used to control how SVG
    // content blends with the canvas below.
    svgHighlightLayer = pageEl.ownerDocument.createElementNS(
      SVG_NAMESPACE,
      "svg",
    );
    svgHighlightLayer.setAttribute("class", "memex-highlight-layer");
    pageEl.appendChild(svgHighlightLayer);

    const svgStyle = svgHighlightLayer.style;
    svgStyle.position = "absolute";
    svgStyle.left = `${contentLeft}px`;
    svgStyle.top = `${contentTop}px`;
    svgStyle.width = `${contentWidth}px`;
    svgStyle.height = `${contentHeight}px`;
    svgStyle.pointerEvents = "none";
    svgStyle.zIndex = "2";

    // Use multiply blending so that highlights drawn on top of text darken it
    // rather than making it lighter. This improves contrast and thus readability
    // of highlighted text, especially for overlapping highlights.
    //
    // This choice optimizes for the common case of dark text on a light background.
    svgStyle.mixBlendMode = "multiply";
    keepLayerOnPage(svgHighlightLayer, pageEl);
  }

  const pageRect = pageEl.getBoundingClientRect();
  const highlightRects = highlightEls.map((highlightEl) => {
    const highlightRect = highlightEl.getBoundingClientRect();

    const rect = pageEl.ownerDocument.createElementNS(SVG_NAMESPACE, "rect");

    const x = (highlightRect.left - pageRect.left - contentLeft) / contentWidth;
    const y = (highlightRect.top - pageRect.top - contentTop) / contentHeight;
    const width = highlightRect.width / contentWidth;
    const height = highlightRect.height / contentHeight;

    rect.setAttribute("x", `${x * 100}%`);
    rect.setAttribute("y", `${y * 100}%`);
    rect.setAttribute("width", `${width * 100}%`);
    rect.setAttribute("height", `${height * 100}%`);
    rect.setAttribute(
      "class",
      classnames("hypothesis-svg-highlight", cssClass),
    );

    highlightEl.classList.add("is-transparent");

    // Associate SVG element with highlight for use by `removeHighlights`.
    highlightEl.svgHighlight = rect;
    drawnHighlights.get(svgHighlightLayer)?.add(highlightEl);

    return rect;
  });

  svgHighlightLayer.append(...highlightRects);
}
