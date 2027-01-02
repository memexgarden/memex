import { toEpochMs } from "./firestore-values.ts";

type RunQueryCursorValue =
  | { timestampValue: string }
  | { integerValue: string }
  | { doubleValue: number };

type RunQueryCursor = {
  value: RunQueryCursorValue;
  docPath: string;
};

export function parseRunQueryCursorValue(
  value: unknown,
): RunQueryCursorValue | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  if (
    "timestampValue" in value &&
    typeof value.timestampValue === "string" &&
    value.timestampValue
  ) {
    return { timestampValue: value.timestampValue };
  }
  if (
    "integerValue" in value &&
    typeof value.integerValue === "string" &&
    value.integerValue
  ) {
    return { integerValue: value.integerValue };
  }
  if (
    "doubleValue" in value &&
    typeof value.doubleValue === "number" &&
    Number.isFinite(value.doubleValue)
  ) {
    return { doubleValue: value.doubleValue };
  }
  return null;
}

export function encodeRunQueryCursor(input: RunQueryCursor): string {
  return btoa(JSON.stringify({ v: 3, ...input }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function decodeRunQueryCursor(
  token: string | null | undefined,
  timestampField: "updatedAt" | "createdAt",
): RunQueryCursor | { tsMs: number; docPath: string } | null {
  if (!token || token.trim() === "") {
    return null;
  }
  try {
    const normalized = token.replaceAll("-", "+").replaceAll("_", "/");
    const padding = "=".repeat((4 - (normalized.length % 4 || 4)) % 4);
    const parsed = JSON.parse(atob(normalized + padding)) as {
      v?: number;
      tsMs?: unknown;
      value?: unknown;
      docPath?: unknown;
    };
    if (typeof parsed.docPath !== "string" || parsed.docPath.trim() === "") {
      return null;
    }
    if (parsed.v === 3) {
      const value = parseRunQueryCursorValue(parsed.value);
      return value ? { value, docPath: parsed.docPath } : null;
    }
    if (parsed.v === 2 && typeof parsed.value === "string" && parsed.value) {
      return {
        value:
          timestampField === "updatedAt"
            ? { timestampValue: parsed.value }
            : { integerValue: parsed.value },
        docPath: parsed.docPath,
      };
    }
    const tsMs = toEpochMs(parsed.tsMs);
    return parsed.v === 1 && tsMs != null
      ? { tsMs, docPath: parsed.docPath }
      : null;
  } catch {
    return null;
  }
}

export function toFirestoreBoundaryValue(
  timestampField: "updatedAt" | "createdAt",
  epochMs: number,
): Record<string, string> {
  if (timestampField === "updatedAt") {
    return { timestampValue: new Date(Math.floor(epochMs)).toISOString() };
  }
  return { integerValue: String(Math.floor(epochMs)) };
}
