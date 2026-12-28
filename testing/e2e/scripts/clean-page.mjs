const imported =
  /@import\s*(?:url\(\s*)?["']?((?:https?:)?\/\/[^"'\s)]+)["']?\s*\)?[^;]*(?:;|$)/gi;

/**
 * The text of a page or script without the values of `apiKey` and the scripts
 * and imported styles of other hosts, which show ads and count visits. The
 * scripts of the site and of its subdomains stay, and so do the names of people
 * on a public page.
 */
export function cleanPage(text, url) {
  const { hostname } = new URL(url);
  // Each name under github.io belongs to another owner.
  const labels = hostname.endsWith(".github.io") ? 3 : 2;
  const site = hostname.split(".").slice(-labels).join(".");
  const isOutside = (address) => {
    const host = new URL(address, url).hostname;
    return host !== site && !host.endsWith("." + site);
  };
  return text
    .replace(
      /<script\b[^>]*\ssrc\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)[^>]*>\s*<\/script>/gi,
      (tag, src) => (isOutside(src) ? "" : tag),
    )
    .replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_, open, css, close) =>
        open +
        css.replace(imported, (rule, address) =>
          isOutside(address) ? "" : rule,
        ) +
        close,
    )
    .replace(/(\bapiKey["']?\s*:\s*["'])[^"']+/g, "$1removed");
}
