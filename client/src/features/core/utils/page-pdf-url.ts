/**
 * The address of the PDF that this page shows, or null. It knows the PDF
 * viewer of the browser, and pages of PDF.js that name their file.
 *
 * `chrome.scripting` also sends the source of this function into tabs, so it
 * must not use anything from outside its body.
 */
export function readPagePdfUrl(): string | null {
  const { href, search } = window.location;
  const toWebUrl = (address: string): string | null => {
    try {
      const url = new URL(address, href);
      if (url.protocol !== "https:" && url.protocol !== "http:") return null;
      // It only tells the viewer where to start.
      url.hash = "";
      return url.href;
    } catch {
      return null;
    }
  };

  // The server decides this, so the address needs no ".pdf".
  if (document.contentType.toLowerCase() === "application/pdf") {
    return toWebUrl(href);
  }

  // Almost every other page stops here, before a look at its elements.
  if (!search.includes("file=")) return null;
  const file = new URLSearchParams(search).get("file")?.trim();
  if (!file) return null;
  const pdfUrl = toWebUrl(file);
  if (!pdfUrl) return null;

  // Many sites have a "file" parameter of their own.
  const isPdfJsPage = document.querySelector("#viewer.pdfViewer") !== null;
  return isPdfJsPage ? pdfUrl : null;
}

/** The PDF viewer of the browser covers the page, and nothing can mark its text. */
export function isBrowserPdfViewer(): boolean {
  return document.contentType.toLowerCase() === "application/pdf";
}
