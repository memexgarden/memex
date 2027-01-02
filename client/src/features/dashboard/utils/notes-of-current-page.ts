import type { ExtUIContextType } from "@/features/core/live/ui/types";
import {
  getContentEntityIdentityIds,
  resolveContentEntityByAnyId,
} from "@/features/core/utils/content-entity-cache";
import type { DashboardState } from "./dashboard-logic-state";

type GlobalLogic = ExtUIContextType["globalLogic"];

/** The open page can have another ID in the library of the person. */
export function isCurrentPage(
  state: Pick<GlobalLogic["state"], "contentEntities" | "currentContentEntity">,
  id: string,
): boolean {
  const { currentContentEntity } = state;
  return (
    currentContentEntity != null &&
    getContentEntityIdentityIds(
      resolveContentEntityByAnyId(state, currentContentEntity),
      currentContentEntity,
    ).has(id)
  );
}

/**
 * Reports that the open page got another ID, for example because the server
 * stored it under that one. Another page does not count: its load first
 * clears the ID.
 */
export function listenForNewPageId(
  globalLogic: Pick<GlobalLogic, "state" | "subscribe">,
  onNewId: (from: string, to: string) => void,
): () => void {
  let pageId = globalLogic.state.currentContentEntity;
  return globalLogic.subscribe(() => {
    const from = pageId;
    pageId = globalLogic.state.currentContentEntity;
    if (from && pageId && from !== pageId) onNewId(from, pageId);
  });
}

type NotesStateByContentId = Pick<
  DashboardState,
  | "notesSourceContextByContentEntityId"
  | "notesForceLoadRequestKeyByContentEntityId"
>;

/** The chosen source and the waiting reload of a page, under its new ID. */
export function moveNotesState(
  state: NotesStateByContentId,
  from: string,
  to: string,
): NotesStateByContentId {
  const move = <Value>(values: Record<string, Value>) => {
    if (!(from in values)) return values;
    const { [from]: value, ...others } = values;
    return { ...others, [to]: value };
  };
  return {
    notesSourceContextByContentEntityId: move(
      state.notesSourceContextByContentEntityId,
    ),
    notesForceLoadRequestKeyByContentEntityId: move(
      state.notesForceLoadRequestKeyByContentEntityId,
    ),
  };
}
