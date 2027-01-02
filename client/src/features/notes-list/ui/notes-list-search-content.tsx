import { MessagePanel } from "@/features/core/ui/components/message-panel";
import { NotesListLogic } from "./notes-list-logic";
import type { NamedEntityAssociation } from "@app/common/features/named-entities/types";
import { lazyEntityResultList } from "@/features/core/live/ui/lazy-app-ui-modules";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import {
  type SearchResultCardOverrides,
  type SearchResultEntity,
} from "@/features/core/live/ui/ui-capabilities";
import type { DashboardViewType } from "@/features/dashboard/types";
import { CommentIcon } from "@/features/icons/ui";
import type { ComponentProps } from "react";
import type { Props } from "./notes-list-props";
import { NotesListLoadingState } from "./notes-list-loading-state";
import {
  NamedEntityAssociationsPanel,
  type NamedEntityFeedbackSubmitter,
} from "./named-entity-associations-panel";
const NOTES_LIST_RESULTS_GAP_PX = 2;
const NOTES_LIST_MAX_MOUNTED_RESULT_ITEMS = 15;

/** At the place where the list shows its own loading state, so nothing moves. */
const NoteCardsLoading = () => (
  <div className="w-full mt-(--memex-search-results-top-offset,2px)">
    <NotesListLoadingState />
  </div>
);

/** The result cards of the search. They load when the list has a note. */
const NoteCards = lazySurface(
  async () => (await lazyEntityResultList.load()).EntityResultList,
  { fallback: <NoteCardsLoading /> },
);

const EmptyNotesPlaceholder = () => (
  <MessagePanel
    size="compact"
    icon={<CommentIcon />}
    title="No notes yet"
    subtitle="Start typing above to add your first note"
  />
);

export const NotesListParentAnnotation = (props: {
  displayContext: Props["displayContext"];
  selectedNotesRenderKey: string;
  dashboardCardViewType: DashboardViewType | undefined;
  annotationReferenceSuppressionContentEntityId: string | undefined;
  suppressedAnnotationReferenceEntityIds: string[];
  handleOpenNestedNotes: (contentEntityId: string) => void;
  getResultCardOverrides: (
    entity: SearchResultEntity,
  ) => SearchResultCardOverrides | undefined;
  isResultEntityEditable: (entity: SearchResultEntity) => boolean;
  logic: NotesListLogic;
  resolvedContentEntityId: string;
  parentAnnotationContentEntitySetLoadState: "success" | "running";
  isSingleNoteCard: boolean;
}) => {
  const {
    selectedNotesRenderKey,
    dashboardCardViewType,
    annotationReferenceSuppressionContentEntityId,
    suppressedAnnotationReferenceEntityIds,
    handleOpenNestedNotes,
    getResultCardOverrides,
    isResultEntityEditable,
    logic,
    resolvedContentEntityId,
    parentAnnotationContentEntitySetLoadState,
    isSingleNoteCard,
  } = props;
  return (
    <div
      data-feature-part="ParentAnnotationContainer"
      className="flex flex-none min-h-0 pt-2.5 w-full"
      data-testid="notes-parent-annotation-container"
    >
      {parentAnnotationContentEntitySetLoadState === "success" ? (
        <NoteCards
          contentEntitySet={{
            key: `${selectedNotesRenderKey}:parent`,
            ids: [resolvedContentEntityId],
            updateMode: "patch",
          }}
          contentEntitySetLoadState={parentAnnotationContentEntitySetLoadState}
          hideEndOfResultsFooter
          displayContext={props.displayContext}
          resultCardEditorContext="notes"
          resultsListGapPx={NOTES_LIST_RESULTS_GAP_PX}
          maxMountedVirtualResultItems={NOTES_LIST_MAX_MOUNTED_RESULT_ITEMS}
          dashboardViewType={dashboardCardViewType}
          disableResultsScroll
          currentContentEntityId={annotationReferenceSuppressionContentEntityId}
          suppressedAnnotationReferenceEntityIds={
            suppressedAnnotationReferenceEntityIds
          }
          relatedContentTypes={["annotation"]}
          onOpenNotes={handleOpenNestedNotes}
          getResultCardOverrides={getResultCardOverrides}
          isResultEntityEditable={isResultEntityEditable}
          onDeleteResultEntity={(entityId) => logic.deleteNote(entityId)}
          forceExpandedContentEntityIds={
            isSingleNoteCard ? [resolvedContentEntityId] : undefined
          }
          overrideChatThreadClick
          forceSingleColumnCards
          fullWidthSingleColumnCards={isSingleNoteCard}
          disableResultCardActions={isSingleNoteCard}
          renderLoadingState={() => <NotesListLoadingState />}
        />
      ) : (
        <NoteCardsLoading />
      )}
    </div>
  );
};

export const NotesListRepliesContent = (props: {
  displayContext: Props["displayContext"];
  initialEditNoteId: Props["initialEditNoteId"];
  initialEditRequestKey: Props["initialEditRequestKey"];
  selectedNotesRenderKey: string;
  dashboardCardViewType: DashboardViewType | undefined;
  annotationReferenceSuppressionContentEntityId: string | undefined;
  suppressedAnnotationReferenceEntityIds: string[];
  handleOpenNestedNotes: (contentEntityId: string) => void;
  getResultCardOverrides: (
    entity: SearchResultEntity,
  ) => SearchResultCardOverrides | undefined;
  isResultEntityEditable: (entity: SearchResultEntity) => boolean;
  logic: NotesListLogic;
  resolvedContentEntityId: string;
  isNamedEntitiesSection: boolean;
  namedEntityAssociations: NamedEntityAssociation[];
  namedEntityAssociationsLoadState: ComponentProps<
    typeof NamedEntityAssociationsPanel
  >["loadState"];
  namedEntityAssociationsLoadError: ComponentProps<
    typeof NamedEntityAssociationsPanel
  >["loadError"];
  retryNamedEntities: () => void;
  submitNamedEntityFeedback: NamedEntityFeedbackSubmitter;
  shouldShowEmptyNotesPlaceholder: boolean;
  shouldRenderNotesSearchList: boolean;
  isAnnotationRepliesMode: boolean;
  noteIds: string[];
  notesContentEntitySetUpdateMode: "patch" | "reload";
  notesContentEntitySetLoadState: "success" | "running" | "error";
  expandedNewlySavedNoteIds: string[];
}) => {
  const {
    selectedNotesRenderKey,
    dashboardCardViewType,
    annotationReferenceSuppressionContentEntityId,
    suppressedAnnotationReferenceEntityIds,
    handleOpenNestedNotes,
    getResultCardOverrides,
    isResultEntityEditable,
    logic,
    resolvedContentEntityId,
    isNamedEntitiesSection,
    namedEntityAssociations,
    namedEntityAssociationsLoadState,
    namedEntityAssociationsLoadError,
    retryNamedEntities,
    submitNamedEntityFeedback,
    shouldShowEmptyNotesPlaceholder,
    shouldRenderNotesSearchList,
    isAnnotationRepliesMode,
    noteIds,
    notesContentEntitySetUpdateMode,
    notesContentEntitySetLoadState,
    expandedNewlySavedNoteIds,
  } = props;
  return isNamedEntitiesSection ? (
    <NamedEntityAssociationsPanel
      contentEntityId={resolvedContentEntityId}
      associations={namedEntityAssociations}
      loadState={namedEntityAssociationsLoadState}
      loadError={namedEntityAssociationsLoadError}
      onRetryLoad={retryNamedEntities}
      onSubmitFeedback={submitNamedEntityFeedback}
    />
  ) : shouldShowEmptyNotesPlaceholder ? (
    <div
      data-feature-part="ParentAnnotationContainer"
      className="flex flex-none min-h-0 pt-2.5 w-full"
      data-testid="notes-parent-annotation-container"
    >
      <EmptyNotesPlaceholder />
    </div>
  ) : shouldRenderNotesSearchList ? (
    <div
      data-feature-part="ScopedSearchListContainer"
      className={
        isAnnotationRepliesMode
          ? "flex flex-none min-h-0 w-full"
          : "flex flex-auto min-h-0 w-full"
      }
      data-testid={
        isAnnotationRepliesMode
          ? "notes-replies-container"
          : "notes-scroll-container"
      }
    >
      {noteIds.length > 0 ? (
        <NoteCards
          contentEntitySet={{
            key: selectedNotesRenderKey,
            ids: noteIds,
            updateMode: notesContentEntitySetUpdateMode,
          }}
          contentEntitySetLoadState={notesContentEntitySetLoadState}
          hideEndOfResultsFooter
          displayContext={props.displayContext}
          resultCardEditorContext="notes"
          resultsListGapPx={NOTES_LIST_RESULTS_GAP_PX}
          maxMountedVirtualResultItems={NOTES_LIST_MAX_MOUNTED_RESULT_ITEMS}
          dashboardViewType={dashboardCardViewType}
          disableResultsScroll={isAnnotationRepliesMode}
          currentContentEntityId={annotationReferenceSuppressionContentEntityId}
          suppressedAnnotationReferenceEntityIds={
            suppressedAnnotationReferenceEntityIds
          }
          relatedContentTypes={["annotation"]}
          onOpenNotes={handleOpenNestedNotes}
          getResultCardOverrides={getResultCardOverrides}
          isResultEntityEditable={isResultEntityEditable}
          onDeleteResultEntity={(entityId) => logic.deleteNote(entityId)}
          initialEditContentEntityId={props.initialEditNoteId}
          initialEditRequestKey={props.initialEditRequestKey}
          forceExpandedContentEntityIds={expandedNewlySavedNoteIds}
          overrideChatThreadClick
          forceSingleColumnCards
          renderLoadingState={() => <NotesListLoadingState />}
        />
      ) : (
        <NoteCardsLoading />
      )}
    </div>
  ) : null;
};
