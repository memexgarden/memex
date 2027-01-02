import type { Browser } from "@e2e-dev/web";

/** The WebViews and their host share one browser's network connection. */
export async function disconnectMobileWebViews(browser: Browser) {
  const canReachHost = () =>
    browser.evaluate(() =>
      fetch(location.href, { cache: "no-store" }).then(
        () => true,
        () => false,
      ),
    );
  if (!(await canReachHost())) throw new Error("Mobile host already offline");
  await browser.route(/^https?:\/\//, (route) => route.abort());
  if (await canReachHost()) throw new Error("Mobile host still online");
}

/** The hidden sidebar loads its panels early, and nothing shows the end. */
export async function waitForSidebarDownloads(browser: Browser): Promise<void> {
  await browser.evaluate(async () => {
    const frame = Array.from(document.getElementsByTagName("iframe")).find(
      (el) => el.getAttribute("aria-label") === "Memex sidebar",
    );
    const page = frame?.contentWindow as (Window & typeof globalThis) | null;
    if (!page) throw new Error("Missing sidebar");
    let lastDownload = performance.now();
    const downloads = new page.PerformanceObserver(() => {
      lastDownload = performance.now();
    });
    downloads.observe({ type: "resource" });
    const complete = new Set<string>();
    for (;;) {
      // The observer reports a download only when it ends. A fetch of the
      // same file waits for a download that still runs.
      const files = Array.from(
        page.document.querySelectorAll<HTMLLinkElement>(
          'link[rel="modulepreload"], link[rel="stylesheet"]',
        ),
        (link) => link.href,
      ).filter((href) => !complete.has(href));
      if (!files.length && performance.now() - lastDownload >= 500) break;
      await Promise.all(
        files.map(async (href) => {
          await (await fetch(href)).arrayBuffer();
          complete.add(href);
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    downloads.disconnect();
    return true;
  });
}
