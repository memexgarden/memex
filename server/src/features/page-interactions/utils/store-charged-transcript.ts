import { Effect } from "effect";
import type { BackendDatabaseClient } from "../../core/database/database";
import { attemptWrite } from "../../core/utils/attempt";
import { toCommonJson } from "../../core/utils/to-common-json";
import type { TranscriptDebit } from "../../transcription/types";
import {
  offloadContentBodies,
  type PageBodyStorage,
} from "./offload-content-bodies";

export interface ChargedTranscript {
  contentEntityId: string;
  mediaIndex: number;
  patch: Record<string, unknown>;
  debit: TranscriptDebit;
}

/**
 * Stores a transcript and debits its price in one transaction. Safe to send
 * again. The provider is already paid, so a user who cannot pay all of it keeps
 * the transcript: the returned reason tells what happened to the debit.
 */
export function storeChargedTranscript(
  deps: { db: BackendDatabaseClient; contentBodies: PageBodyStorage },
  { contentEntityId, mediaIndex, patch, debit }: ChargedTranscript,
): Effect.Effect<string, unknown> {
  return Effect.gen(function* () {
    const { media } = yield* attemptWrite(() =>
      offloadContentBodies({
        contentBodies: deps.contentBodies,
        contentEntityId,
        metadata: { media: [patch] },
      }),
    );
    const { data, error } = yield* attemptWrite(() =>
      deps.db.rpc("memex_store_charged_transcript", {
        p_content_entity_id: contentEntityId,
        p_media_index: mediaIndex,
        p_media_patch: toCommonJson(media[0]),
        p_user_id: debit.userId,
        p_usage_micros: debit.usageMicros,
        p_price_version: debit.priceVersion,
        p_updated_at_ms: Date.now(),
      }),
    );
    if (error) return yield* Effect.fail(error);
    return data;
  });
}
