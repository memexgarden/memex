function isLikelyWebUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function getImportableWebUrl(value: string): string | null {
  const trimmedValue = value.trim();
  if (!trimmedValue || /\s/.test(trimmedValue)) {
    return null;
  }

  if (isLikelyWebUrl(trimmedValue)) {
    return trimmedValue;
  }

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmedValue);
  if (hasExplicitScheme) {
    return null;
  }

  try {
    const urlWithHttpsScheme = `https://${trimmedValue}`;
    const parsed = new URL(urlWithHttpsScheme);
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname.length === 0 ||
      (!hostname.includes(".") && hostname !== "localhost")
    ) {
      return null;
    }
    return urlWithHttpsScheme;
  } catch {
    return null;
  }
}

/** Without the comma that a copied list leaves at the end. */
const dropTrailingCommas = (value: string): string =>
  value.replace(/[,\s]+$/, "");

/**
 * People separated addresses with a comma before. A comma can also be part of
 * an address, so only one before a space or a new address separates. Words that
 * look like a host, such as "node.js, next.js", are a search.
 */
export function isCommaUrlList(value: string): boolean {
  const text = dropTrailingCommas(value.trim());
  return (
    /,(?=\s|https?:\/\/)/i.test(text) &&
    text
      .split(/,(?=\s|https?:\/\/)|\s+/i)
      .every((entry) => entry.length === 0 || isLikelyWebUrl(entry))
  );
}

/** The addresses of a text that has one address per line and nothing else. */
export function getImportableWebUrls(value: string): string[] {
  if (isCommaUrlList(value)) {
    return [];
  }

  const lines = value
    .split("\n")
    .map((line) => dropTrailingCommas(line.trim()))
    .filter((line) => line.length > 0);
  // The search fields turn a pasted line break into a space. Words that look
  // like a host, such as "node.js next.js", stay a search.
  const words = lines.flatMap((line) => line.split(/\s+/));
  const entries = words.every(isLikelyWebUrl) ? words : lines;

  const uniqueUrls = new Set<string>();
  for (const entry of entries) {
    const importableUrl = getImportableWebUrl(entry);
    if (!importableUrl) {
      return [];
    }
    uniqueUrls.add(importableUrl);
  }

  return Array.from(uniqueUrls);
}
