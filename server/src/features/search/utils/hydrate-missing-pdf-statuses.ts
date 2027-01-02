import { Effect } from "effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { SearchResultProjection } from "@app/common/features/search/utils/stream-search";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import type { PgAuthContext } from "../types";
import {
  missingPdfStatusIds,
  mergePdfStatuses,
} from "@app/common/features/core/utils/search/pdf-lifecycle-status";
export const hydrateMissingPdfStatuses = Effect.fnUntraced(function* (params: {
  results: ContentEntity[];
  deps: FunctionHandlerDeps;
  projection?: SearchResultProjection;
  authContext?: PgAuthContext;
}) {
  const { results, deps, projection, authContext } = params;
  const missingPdfIds = missingPdfStatusIds(results, projection);
  if (missingPdfIds.length === 0) {
    return results;
  }
  const statuses = yield* deps.storage.search.getContentEntityLifecycleStatuses(
    missingPdfIds,
    authContext,
  );
  return mergePdfStatuses(results, statuses);
});
