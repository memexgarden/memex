const ATTRIBUTE_PATTERN =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s"'>]+))?/g;

/** Reads a quoted attribute. The first one with the exact name counts. */
export function getAttributeFromTag(
  tag: string,
  attrName: string,
): string | undefined {
  const name = attrName.toLowerCase();
  for (const match of tag.matchAll(ATTRIBUTE_PATTERN)) {
    if (match[1].toLowerCase() === name) {
      return match[2] || match[3] || undefined;
    }
  }
  return undefined;
}
