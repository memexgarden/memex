function isWebAddress(text: string): boolean {
  if (/\s/.test(text)) return false;
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(text);
  if (hasScheme && !/^https?:/i.test(text)) return false;
  const address = hasScheme ? text : `https://${text}`;
  if (!URL.canParse(address)) return false;
  const { hostname } = new URL(address);
  return hasScheme || hostname.includes(".") || hostname === "localhost";
}

/** One entry per line, without the comma that a copied list leaves at its end. */
export function getAddContentLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim().replace(/[,\s]+$/, ""))
    .filter(Boolean);
}

/** A host never has a comma, so there one also separates "a.com,b.com". */
function splitHosts(entry: string): string[] {
  const start = /^(?:https?:\/\/)?[^/?#]*/i.exec(entry)?.[0] ?? "";
  const hosts = start.split(",");
  const rest = entry.slice(start.length);
  return [...hosts.slice(0, -1), `${hosts.at(-1)}${rest}`];
}

/**
 * True when a line has several addresses with commas between them. A comma can
 * also be part of a path or query, so there only one before a space or a new
 * address separates. This form takes only links, so "a.com, b.com" counts as
 * a list here, while the search field keeps it a search.
 */
export function hasCommaUrlList(lines: string[]): boolean {
  return lines.some((line) => {
    const entries = line
      .split(/,(?=\s|https?:\/\/)/i)
      .flatMap((entry) => splitHosts(entry.trim()))
      .map((entry) => entry.trim())
      .filter(Boolean);
    return entries.length > 1 && entries.every(isWebAddress);
  });
}
