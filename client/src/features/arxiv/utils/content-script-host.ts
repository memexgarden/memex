const ARXIV_HOSTNAME = "arxiv.org";

export function isArxivHost(
  location: Pick<Location, "protocol" | "hostname">,
): boolean {
  return location.protocol === "https:" && location.hostname === ARXIV_HOSTNAME;
}

/** The pages with a paper or a list of papers, which get the buttons. */
export function isArxivButtonsPage(
  location: Pick<Location, "protocol" | "hostname" | "pathname">,
): boolean {
  // Whole path segments, so `/abs` does not match `/abstract`.
  return isArxivHost(location) && /^\/(abs|list)(\/|$)/.test(location.pathname);
}
