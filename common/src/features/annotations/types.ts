import type { JSONContent } from "@app/common/features/core/types/tiptap-json-content";

export const VIEW_REFERENCE_PREFIX = "view:";
export const TAG_REFERENCE_PREFIX = "tag:";

export const createTagReferenceId = (tagId: string): string =>
  `${TAG_REFERENCE_PREFIX}${tagId}`;

export const parsePrefixedReferenceId = (
  referenceId: string,
  prefix: string,
): string | null => {
  if (!referenceId.startsWith(prefix)) {
    return null;
  }

  const id = referenceId.slice(prefix.length).trim();
  return id.length > 0 ? id : null;
};

function traverseTextContent(
  content: JSONContent | JSONContent[],
  callback: (node: JSONContent) => void,
) {
  if (Array.isArray(content)) {
    content.forEach((child) => traverseTextContent(child, callback));
    return;
  }

  callback(content);

  if (content.content) {
    traverseTextContent(content.content, callback);
  }
}

function extractTextFromNode(
  content: JSONContent | JSONContent[] | undefined,
): string {
  if (!content) {
    return "";
  }

  let textContent = "";

  traverseTextContent(content, (node) => {
    if (node.type === "text" && typeof node.text === "string") {
      textContent += node.text;
    }
  });

  return textContent;
}

export function extractTextFromTiptapJSON(props: { content: JSONContent }) {
  return extractTextFromNode(props.content);
}

export function extractParagraphTextChunksFromTiptapJSON(props: {
  content: JSONContent;
}): Array<{
  index: number;
  text: string;
  elementType: "paragraph";
}> {
  const chunks: Array<{
    index: number;
    text: string;
    elementType: "paragraph";
  }> = [];

  traverseTextContent(props.content, (node) => {
    if (node.type !== "paragraph") {
      return;
    }

    const text = extractTextFromNode(node).trim();
    if (text.length === 0) {
      return;
    }

    chunks.push({
      index: chunks.length,
      text,
      elementType: "paragraph",
    });
  });

  return chunks;
}

export const STALE_ANNOTATION_CONFLICT_ERROR_CODE =
  "STALE_ANNOTATION_CONFLICT" as const;

export const STALE_ANNOTATION_CONFLICT_MESSAGE =
  "This note was updated on another device. Reload to view the latest version.";

const MAX_EXPECTED_UPDATED_AT_MS = 8_640_000_000_000_000 - 1;

/** A note write carried an expected server revision that no longer matches the stored row. */
export class StaleAnnotationConflictError extends Error {
  readonly errorCode = STALE_ANNOTATION_CONFLICT_ERROR_CODE;
  readonly httpStatus = 409;

  constructor(message = STALE_ANNOTATION_CONFLICT_MESSAGE) {
    super(message);
    this.name = "StaleAnnotationConflictError";
  }
}

export function isStaleAnnotationConflictMessage(message: unknown): boolean {
  if (typeof message !== "string") return false;
  return (
    message.includes(STALE_ANNOTATION_CONFLICT_ERROR_CODE) ||
    message === STALE_ANNOTATION_CONFLICT_MESSAGE
  );
}

export function isStaleAnnotationConflictError(error: unknown): boolean {
  if (error instanceof StaleAnnotationConflictError) {
    return true;
  }
  return (
    error != null &&
    typeof error === "object" &&
    (error as { errorCode?: unknown }).errorCode ===
      STALE_ANNOTATION_CONFLICT_ERROR_CODE
  );
}

export type AnnotationExpectedUpdatedAt = string | number | null;

export function parseUpdatedAtIso(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) return undefined;
  return trimmed;
}

export function isValidExpectedUpdatedAt(
  value: unknown,
): value is AnnotationExpectedUpdatedAt {
  if (value === null) return true;
  if (typeof value === "number") {
    return (
      Number.isSafeInteger(value) &&
      Math.abs(value) <= MAX_EXPECTED_UPDATED_AT_MS &&
      !Number.isNaN(new Date(value).getTime()) &&
      !Number.isNaN(new Date(value + 1).getTime())
    );
  }
  return parseUpdatedAtIso(value) !== undefined;
}

function parseTimestampMicros(iso: string): {
  ms: number;
  subMsMicros: number;
} | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const fractionalMatch = /\.(\d+)/.exec(iso);
  if (!fractionalMatch) return { ms, subMsMicros: 0 };
  const digits = fractionalMatch[1].slice(0, 6).padEnd(6, "0");
  // The first three fractional digits are already represented in `ms`.
  return { ms, subMsMicros: Number(digits.slice(3, 6)) };
}

export function compareIsoTimestamps(
  leftIso: string,
  rightIso: string,
): number {
  const left = parseTimestampMicros(leftIso);
  const right = parseTimestampMicros(rightIso);
  if (!left || !right) {
    return leftIso.localeCompare(rightIso);
  }
  if (left.ms !== right.ms) return left.ms - right.ms;
  return left.subMsMicros - right.subMsMicros;
}

export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJsonValue(item, right[index]))
    );
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter(
    (key) => leftRecord[key] !== undefined,
  );
  const rightKeys = Object.keys(rightRecord).filter(
    (key) => rightRecord[key] !== undefined,
  );
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(rightRecord, key) &&
      sameJsonValue(leftRecord[key], rightRecord[key]),
  );
}

function collectLinkUrls(node: unknown, urls: string[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) collectLinkUrls(child, urls);
    return;
  }
  const record = node as {
    marks?: Array<{ type?: unknown; attrs?: { href?: unknown } }>;
    content?: unknown;
  };
  if (Array.isArray(record.marks)) {
    for (const mark of record.marks) {
      if (
        mark?.type === "link" &&
        typeof mark.attrs?.href === "string" &&
        mark.attrs.href.trim().length > 0
      ) {
        urls.push(mark.attrs.href.trim());
      }
    }
  }
  if (record.content) collectLinkUrls(record.content, urls);
}

export function formatPreservedLocalDraftText(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const plainText = extractTextFromTiptapJSON({
    content: content as JSONContent,
  }).trim();
  const urls: string[] = [];
  collectLinkUrls(content, urls);
  const plainTokens = new Set(plainText.split(/\s+/).filter(Boolean));
  const uniqueUrls = [...new Set(urls)].filter((url) => !plainTokens.has(url));
  if (uniqueUrls.length === 0) return plainText;
  return plainText
    ? `${plainText}\n${uniqueUrls.join("\n")}`
    : uniqueUrls.join("\n");
}

export function hasAnnotationRevisionAdvanced(params: {
  serverUpdatedAt?: number;
  serverUpdatedAtIso?: string;
  baseUpdatedAt?: number;
  baseUpdatedAtIso?: string;
}): boolean {
  const serverIso = parseUpdatedAtIso(params.serverUpdatedAtIso);
  const baseIso = parseUpdatedAtIso(params.baseUpdatedAtIso);
  if (serverIso && baseIso) {
    return compareIsoTimestamps(serverIso, baseIso) > 0;
  }
  return (
    typeof params.baseUpdatedAt === "number" &&
    Number.isFinite(params.baseUpdatedAt) &&
    typeof params.serverUpdatedAt === "number" &&
    Number.isFinite(params.serverUpdatedAt) &&
    params.serverUpdatedAt > params.baseUpdatedAt
  );
}
