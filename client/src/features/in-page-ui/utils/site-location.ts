export function resolveKindleImportMarketplaceDomain(): string | undefined {
  if (
    typeof window === "undefined" ||
    !window.location.hostname.startsWith("read.")
  ) {
    return undefined;
  }

  return window.location.hostname.replace(/^read\./, "");
}

export function isYouTubeWatchLocation(
  url?: string,
  options?: { includeEmbed?: boolean },
): boolean {
  const locationUrl =
    url ?? (typeof window !== "undefined" ? window.location.href : null);
  if (!locationUrl) {
    return false;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(locationUrl);
  } catch {
    return false;
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  return (
    hostname === "youtu.be" ||
    hostname.endsWith(".youtu.be") ||
    ((hostname === "youtube.com" || hostname.endsWith(".youtube.com")) &&
      (parsedUrl.pathname.startsWith("/watch") ||
        parsedUrl.pathname.startsWith("/shorts") ||
        (options?.includeEmbed === true &&
          parsedUrl.pathname.startsWith("/embed"))))
  );
}
