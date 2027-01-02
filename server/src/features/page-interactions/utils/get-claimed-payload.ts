import { withForcedRetryProcessing } from "~/features/core/utils/with-forced-retry-processing";
import type { ClaimedSaveRequest } from "../../content-processing/types";
import type { SaveContentItemInput } from "./save-content-entity-shared";

export function getClaimedPayload(
  payload: SaveContentItemInput,
  { retried, tags }: ClaimedSaveRequest,
): SaveContentItemInput {
  const tagged = tags ? { ...payload, ...tags } : payload;
  return retried ? withForcedRetryProcessing(tagged) : tagged;
}
