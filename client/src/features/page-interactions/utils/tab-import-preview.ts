import type {
  CurrentWindowTab,
  CurrentWindowTabImportPreview,
} from "../services/types";

/** Decides which tabs can be imported, and why the others cannot. */
export function buildTabImportPreview(
  tabs: CurrentWindowTab[],
): CurrentWindowTabImportPreview {
  const preview: CurrentWindowTabImportPreview = {
    supportedTabs: [],
    unsupportedTabs: [],
  };

  for (const tab of tabs) {
    const title = tab.title?.trim() || tab.url || "Untitled tab";
    const { faviconUrl } = tab;

    if (tab.id == null) {
      preview.unsupportedTabs.push({
        title,
        url: tab.url,
        faviconUrl,
        reason: "This tab has no browser tab id.",
      });
      continue;
    }

    const url = tab.url?.trim();
    if (!url) {
      preview.unsupportedTabs.push({
        tabId: tab.id,
        title,
        faviconUrl,
        reason: getUnsupportedTabReason(url),
      });
      continue;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      preview.unsupportedTabs.push({
        tabId: tab.id,
        title,
        url,
        faviconUrl,
        reason: getUnsupportedTabReason(url),
      });
      continue;
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      preview.unsupportedTabs.push({
        tabId: tab.id,
        title,
        url,
        faviconUrl,
        reason: getUnsupportedTabReason(url),
      });
      continue;
    }

    preview.supportedTabs.push({ tabId: tab.id, title, url, faviconUrl });
  }

  return preview;
}

function getUnsupportedTabReason(url?: string): string {
  const trimmedUrl = url?.trim();
  if (!trimmedUrl) {
    return "This tab has no URL to import.";
  }

  try {
    const parsedUrl = new URL(trimmedUrl);
    if (
      parsedUrl.protocol === "chrome:" ||
      parsedUrl.protocol === "edge:" ||
      parsedUrl.protocol === "brave:" ||
      parsedUrl.protocol === "about:"
    ) {
      return "Browser pages cannot be imported.";
    }
    if (
      parsedUrl.protocol === "chrome-extension:" ||
      parsedUrl.protocol === "moz-extension:"
    ) {
      return "Extension pages cannot be imported.";
    }
    if (parsedUrl.protocol === "file:") {
      return "Local files cannot be imported.";
    }
  } catch {
    return "This tab URL is invalid.";
  }

  return "Only http and https pages can be imported.";
}
