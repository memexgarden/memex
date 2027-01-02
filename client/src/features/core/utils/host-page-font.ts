/** Of its own, so that no text changes when the app adds the same font. */
export const HOST_PAGE_FONT_FAMILY = "Memex Host Page";

/** The extension build puts the font of the theme here. */
export const HOST_PAGE_FONT_PATH = "public/files/fonts/bundled/CalSansVF.woff2";

/**
 * The font of the theme, for elements that Memex adds to a website without the
 * app. A shadow root ignores `@font-face`, so the rule goes into the page.
 */
export function addHostPageFont(document: Document, signal: AbortSignal): void {
  const style = document.createElement("style");
  style.textContent = `@font-face {
  font-family: "${HOST_PAGE_FONT_FAMILY}";
  font-display: swap;
  font-weight: 400 700;
  src: url("${chrome.runtime.getURL(HOST_PAGE_FONT_PATH)}") format("woff2");
}`;
  document.head.append(style);
  signal.addEventListener("abort", () => style.remove(), { once: true });
}
