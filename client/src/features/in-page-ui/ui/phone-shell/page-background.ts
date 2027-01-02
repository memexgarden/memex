/** Only a colour with its own alpha value: the last 0 of `rgb(0, 0, 0)` is blue. */
const isTransparent = (color: string): boolean =>
  /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(color);

/** What the browser draws behind a website without a background: dark under a dark `color-scheme`. */
function readCanvasColor(bars: HTMLElement): string {
  const probe = bars.ownerDocument.createElement("span");
  probe.style.colorScheme = getComputedStyle(
    bars.ownerDocument.documentElement,
  ).colorScheme;
  probe.style.backgroundColor = "Canvas";
  bars.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

/**
 * Gives the phone bars the background colour of the website, as
 * `--memex-page-background`. The edge fades of the footer end in it, because
 * the website can be dark while Memex is light, and the other way round.
 */
export function followPageBackground(bars: HTMLElement): () => void {
  const document = bars.ownerDocument;
  const update = () => {
    const color = [document.body, document.documentElement]
      .filter((element) => element != null)
      .map((element) => getComputedStyle(element).backgroundColor)
      .find((value) => !isTransparent(value));
    bars.style.setProperty(
      "--memex-page-background",
      color ?? readCanvasColor(bars),
    );
  };
  const changes = new MutationObserver(update);
  const watch = (element: HTMLElement) =>
    // Each website names the attribute of its theme differently.
    changes.observe(element, { attributes: true });
  watch(document.documentElement);
  if (document.body) watch(document.body);
  const listeners = new AbortController();
  const { signal } = listeners;
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", update, { signal });
  // The website's styles can arrive after the bars.
  window.addEventListener("load", update, { signal });
  // A website that fades to its new theme has the new colour only at the end.
  document.addEventListener("transitionend", update, { signal });
  update();
  return () => {
    changes.disconnect();
    listeners.abort();
  };
}
