import { Effect } from "effect";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import type { ContentProcessingStorageDeps } from "../types";
import { mergeSaveTags, MAX_SHARE_ROUNDS } from "./merge-save-tags";
import { nowIso, toCommonJson } from "./processing-requests-helpers";

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableJsonValue);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, stableJsonValue(record[key])]),
    );
  }

  return value;
}

function stableJsonStringify(value: unknown): string {
  return JSON.stringify(stableJsonValue(value));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function hashContentProcessingPayload(params: {
  userId: string | null;
  payload: unknown;
}): Promise<string> {
  const subtleCrypto = globalThis.crypto?.subtle;
  if (!subtleCrypto) {
    throw new Error("crypto.subtle is not available for payload hashing");
  }

  const serializedPayload = stableJsonStringify(params.payload);
  const payloadHashInput = `${params.userId ?? "anonymous"}:${serializedPayload}`;
  const digest = await subtleCrypto.digest(
    "SHA-256",
    new TextEncoder().encode(payloadHashInput),
  );
  return bytesToHex(new Uint8Array(digest));
}

/**
 * A save by link can come after one that brought the text of the page. Only that
 * browser may be able to read the page, so its text stays in the request.
 */
function keepPageText(payload: unknown, stored: unknown): unknown {
  type Save = { data?: { html?: unknown; url?: unknown } } | null;
  const before = (stored as Save)?.data;
  const data = (payload as Save)?.data;
  return data?.url && before?.html && !data.html
    ? { ...(payload as object), data: { ...before, ...data } }
    : payload;
}

export function describeRefusal(message: string) {
  return {
    overall_status: "failed",
    fetch_status: "failed",
    fetch_finished_at: nowIso(),
    fetch_error: message,
    last_error_stage: "fetch",
    last_error_message: message,
  };
}

/**
 * A later try must survive a stop while it waits for the first fetch. A refused
 * try also updates a request that failed before, and counts as its next try.
 */
export function storeSavePayload(
  deps: ContentProcessingStorageDeps,
  id: string,
  payload: unknown,
  refusal?: string,
) {
  return Effect.gen(function* () {
    const storage = deps.storage.contentProcessing;
    for (let round = 0; round < MAX_SHARE_ROUNDS; round++) {
      const row = yield* attempt(() => storage.loadRequest(id));
      const isRefusedAgain = refusal && row?.fetch_status === "failed";
      if (
        !row ||
        !(isRefusedAgain || ["running", "pending"].includes(row.fetch_status))
      )
        return false;
      // A concurrent import may already have added tags to this same request.
      const tags = mergeSaveTags(payload, row.original_payload);
      const next = keepPageText(
        tags ? { ...(payload as object), ...tags } : payload,
        row.original_payload,
      );
      const hash = yield* attempt(() =>
        hashContentProcessingPayload({ userId: row.user_id, payload: next }),
      );
      if (!isRefusedAgain && hash === row.original_payload_hash) return true;
      const updated = yield* attemptWrite(() =>
        storage.updateRequestIfUnchanged({
          requestId: id,
          updatedAt: row.updated_at,
          patch: {
            original_payload: toCommonJson(next),
            original_payload_hash: hash,
            ...(isRefusedAgain
              ? {
                  ...describeRefusal(refusal),
                  fetch_attempts: row.fetch_attempts + 1,
                  // The code of the earlier failure.
                  result_payload: toCommonJson({
                    ...(row.result_payload as object | null),
                    errorCode: null,
                  }),
                }
              : {}),
          },
        }),
      );
      if (updated) return true;
    }
    return yield* Effect.fail(new Error("Could not update the pending save"));
  });
}
