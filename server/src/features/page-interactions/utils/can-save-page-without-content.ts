import type { SaveContentUrlInput } from "@app/common/features/page-interactions/handlers/types";
import type {
  SaveContentInputInternal,
  StoredShareAccess,
} from "../logic/types";

/** Whether a save belongs to a share, so that other people need its page too. */
export function isSaveForShare(
  payload: (SaveContentInputInternal | SaveContentUrlInput) & StoredShareAccess,
): boolean {
  return Boolean(
    payload.sharedResourceId ?? payload.grantedShareId ?? payload.publicToken,
  );
}

/** Whether a page that nobody can fetch still goes into the library of the user. */
export function canSavePageWithoutContent(
  payload: SaveContentInputInternal,
): boolean {
  return !(
    payload.requireSharedWebPage ||
    payload.requirePageContent ||
    payload.skipUserLibrary ||
    isSaveForShare(payload)
  );
}
