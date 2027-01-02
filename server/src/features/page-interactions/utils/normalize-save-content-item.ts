import {
  normalizeUserSaveContentInput,
  withoutBillingExemption,
  withoutServiceOnlySaveData,
} from "./normalize-user-save-content-input";
import type {
  FunctionHandlerDeps,
  SaveContentItemInput,
} from "./save-content-entity-shared";

export function normalizeSaveContentItem(params: {
  item: SaveContentItemInput;
  deps: Pick<FunctionHandlerDeps, "isServiceRequest">;
}) {
  // Only another backend service may exempt a save from billing.
  return normalizeUserSaveContentInput(
    params.deps.isServiceRequest
      ? params.item
      : withoutServiceOnlySaveData(withoutBillingExemption(params.item)),
  );
}
