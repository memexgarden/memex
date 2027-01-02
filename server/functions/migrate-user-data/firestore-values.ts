function decodeFirestoreValue(
  value: Record<string, unknown> | undefined,
): unknown {
  if (!value) return null;
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("integerValue" in value) {
    const numeric = Number(value.integerValue);
    return Number.isSafeInteger(numeric) ? numeric : value.integerValue;
  }
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("timestampValue" in value) return value.timestampValue;
  if ("stringValue" in value) return value.stringValue;
  if ("bytesValue" in value) return value.bytesValue;
  if ("referenceValue" in value) return value.referenceValue;
  if ("geoPointValue" in value) {
    const gp = value.geoPointValue as Record<string, number>;
    return { latitude: gp.latitude, longitude: gp.longitude };
  }
  if ("arrayValue" in value) {
    const arr =
      (value.arrayValue as { values?: Array<Record<string, unknown>> })
        .values ?? [];
    return arr.map((item) => decodeFirestoreValue(item));
  }
  if ("mapValue" in value) {
    const fields =
      (
        value.mapValue as {
          fields?: Record<string, Record<string, unknown>>;
        }
      ).fields ?? {};
    const decoded: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(fields)) {
      decoded[key] = decodeFirestoreValue(child);
    }
    return decoded;
  }
  return value;
}

export function decodeFirestoreFields(
  fields: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields ?? {})) {
    decoded[key] = decodeFirestoreValue(value);
  }
  return decoded;
}

export function extractDocumentPath(
  fullName: string,
  projectId: string,
): string {
  const prefix = `projects/${projectId}/databases/(default)/documents/`;
  return fullName.startsWith(prefix) ? fullName.slice(prefix.length) : fullName;
}

export function extractDocumentId(path: string): string {
  const segments = path.split("/");
  return segments[segments.length - 1];
}

export function toEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const asNumber = Number(value);
    if (!Number.isNaN(asNumber) && Number.isFinite(asNumber)) {
      return asNumber;
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return null;
}
