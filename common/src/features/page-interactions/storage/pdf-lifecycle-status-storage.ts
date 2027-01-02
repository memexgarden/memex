import type { CommonDataClient } from "@app/common/features/core/database/database-client-types";
import type { SearchResultProjection } from "@app/common/features/core/utils/search/search-result-projection";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { Effect } from "effect";
import { readDatabase } from "../../core/storage/storage-read";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import {
  missingPdfStatusIds,
  mergePdfStatuses,
} from "../../core/utils/search/pdf-lifecycle-status";

export function hydrateMissingPdfStatuses(params: {
  db: CommonDataClient;
  results: ContentEntity[];
  projection?: SearchResultProjection;
}): Promise<ContentEntity[]> {
  const { db, results, projection } = params;
  return runBoundaryEffect(
    Effect.gen(function* () {
      const ids = missingPdfStatusIds(results, projection);
      if (!ids.length) return results;
      const rows = yield* readDatabase(() =>
        db
          .from("content_entities")
          .select("id, lifecycle_status")
          .in("id", ids),
      );
      const statuses = new Map<string, string>();
      for (const row of rows ?? []) {
        if (typeof row.lifecycle_status === "string") {
          statuses.set(row.id, row.lifecycle_status);
        }
      }
      return mergePdfStatuses(results, statuses);
    }),
  );
}
