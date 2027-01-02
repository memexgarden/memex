// Match the address itself. Query strings can contain links to other posts.
// The status RPC and the migration use the same grammar in memex.linkedin_post_key.
export function linkedInPostKey(address: string): string | null {
  const path = address
    .trim()
    .toLowerCase()
    .replace(/^linkedin:/, "")
    .replaceAll("%3a", ":");
  const value = path.startsWith("/") ? "https://www.linkedin.com" + path : path;
  const match =
    value.match(
      /^(?:https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com\/(?:embed\/)?feed\/update\/)?urn:li:(activity|share|ugcpost):([0-9]+)\/?(?:[?#].*)?$/,
    ) ??
    value.match(
      /^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com\/posts\/[^/?#]+-(activity|share|ugcpost)-([0-9]+)(?:-[a-z0-9_-]+)?\/?(?:[?#].*)?$/,
    );
  return match ? `linkedin:${match[1]}:${match[2]}` : null;
}

export function postKeys(...addresses: unknown[]) {
  return [
    ...new Set(
      addresses.flatMap((value) =>
        typeof value === "string" ? (linkedInPostKey(value) ?? []) : [],
      ),
    ),
  ];
}
