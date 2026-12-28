import type { PricingNavigationServiceInterface } from "./types";

export class BrowserPricingNavigationService implements PricingNavigationServiceInterface {
  replaceHash(hash: string) {
    if (window.location.hash !== hash)
      window.history.replaceState(window.history.state, "", hash);
  }

  observeHash(onChange: (hash: string) => void, signal: AbortSignal) {
    const read = () => onChange(window.location.hash);
    window.addEventListener("hashchange", read, { signal });
    read();
  }

  scrollAfterMount(id: string, signal: AbortSignal) {
    // The website router resets scroll position during the initial mount.
    window.requestAnimationFrame(() => {
      if (!signal.aborted && window.location.hash === "#" + id)
        document.getElementById(id)?.scrollIntoView();
    });
  }
}
