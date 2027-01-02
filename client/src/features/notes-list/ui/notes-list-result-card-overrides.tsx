import { extractTextFromTiptapJSON } from "@app/common/features/annotations/types";
import { Button } from "@/features/core/ui/coss/button";
import type { PreservedLocalNoteDraft } from "@/features/global-ui-state/types";
import { NotesListLogic } from "./notes-list-logic";
import type { NotesListViewLogic } from "./notes-list-view-logic";
import type { NotesListViewLogicState } from "../utils/notes-list-view-state";
import { AnnotationEntity } from "@app/common/features/page-interactions/types";
import type { PublicUserProfile } from "@app/common/features/users/handlers/types";
import {
  type SearchResultCardOverrides,
  type SearchResultEntity,
} from "@/features/core/live/ui/ui-capabilities";
import { buildSharedReadPath } from "@app/common/features/core/utils/content/shared-link-url";
import type { Props } from "./notes-list-props";
import type { NotesListState } from "../utils/logic-types";
import { isAnnotationOwnedByCurrentUser } from "../utils/notes-list-display-model";
import { NoteAuthorCachedIdentity } from "./cached-user-avatars";
import {
  NotePrivacyDesktopAction,
  NotePrivacyMobileAction,
} from "./note-privacy-actions";
export function getNotesListResultCardOverrides(params: {
  entity: SearchResultEntity;
  props: Pick<Props, "sourceContext" | "renderMode">;
  state: NotesListState;
  logic: NotesListLogic;
  canEditSelectedSource: boolean;
  currentUserId: string | undefined;
  shouldShowNoteAuthors: boolean;
  publicUserProfilesById: Record<string, PublicUserProfile>;
  requestProfile: (userId: string) => Promise<PublicUserProfile | null>;
  preservedLocalNoteDraftsById?: Record<string, PreservedLocalNoteDraft>;
  viewState?: Pick<
    NotesListViewLogicState,
    | "expandedPreservedDraftNoteIds"
    | "copiedPreservedDraftNoteIds"
    | "preservedDraftCopyErrorByNoteId"
  >;
  viewLogic?: Pick<
    NotesListViewLogic,
    "togglePreservedLocalNoteDraft" | "copyPreservedLocalNoteDraft"
  >;
}): SearchResultCardOverrides | undefined {
  const {
    entity,
    props,
    state,
    logic,
    canEditSelectedSource,
    currentUserId,
    shouldShowNoteAuthors,
    publicUserProfilesById,
    requestProfile,
    preservedLocalNoteDraftsById,
    viewState,
    viewLogic,
  } = params;
  if (entity.type !== "annotation") {
    return undefined;
  }

  const note = entity as AnnotationEntity;
  const hasLocalSaveFailed =
    (note as AnnotationEntity & { localSaveFailed?: boolean })
      .localSaveFailed === true &&
    state.succeededUnsavedNoteRetryIds[note.id] !== true;
  const rawPreservedDraft = preservedLocalNoteDraftsById?.[note.id];
  const savedNoteText = (
    note.content
      ? extractTextFromTiptapJSON({ content: note.content })
      : (note.text ?? "")
  ).trim();
  const hasContentDifference =
    rawPreservedDraft != null &&
    (rawPreservedDraft.text !== savedNoteText ||
      rawPreservedDraft.hasNonTextConflict === true ||
      (rawPreservedDraft.content != null &&
        JSON.stringify(rawPreservedDraft.content) !==
          JSON.stringify(note.content ?? null)));
  const preservedLocalDraft =
    !hasLocalSaveFailed &&
    currentUserId != null &&
    rawPreservedDraft?.userId === currentUserId &&
    hasContentDifference
      ? rawPreservedDraft
      : undefined;
  const isPreservedDraftExpanded =
    viewState?.expandedPreservedDraftNoteIds[note.id] === true;
  const isPreservedDraftCopied =
    viewState?.copiedPreservedDraftNoteIds[note.id] === true;
  const preservedDraftCopyError =
    viewState?.preservedDraftCopyErrorByNoteId[note.id];
  const canEditNote =
    canEditSelectedSource &&
    isAnnotationOwnedByCurrentUser(note, currentUserId);
  const noteAuthor =
    shouldShowNoteAuthors && note.user_id != null
      ? publicUserProfilesById[note.user_id]
      : undefined;
  const noteAuthorName = noteAuthor?.name?.trim() || "Anonymous User";
  const contentHeader =
    noteAuthor && note.user_id != null ? (
      <NoteAuthorCachedIdentity
        userId={note.user_id}
        cache={publicUserProfilesById}
        fallbackName={noteAuthorName}
        requestProfile={requestProfile}
      />
    ) : undefined;
  const readerPath = buildSharedReadPath({
    contentId: note.id,
    inviteToken: props.sourceContext?.publicToken,
  });

  return {
    contentHeader,
    contentHeaderIncludesAnnotationAuthor: contentHeader != null,
    footerActions:
      props.renderMode === "single-note-card" ? (
        <Button
          variant="link"
          render={
            <a
              rel="noopener noreferrer"
              data-feature-part="OpenInReaderLink"
              href={readerPath}
              target="_blank"
              aria-label="Open in reader"
              data-result-card-interactive="true"
              onClick={(event) => {
                event.stopPropagation();
              }}
              className="inline-flex items-center justify-center"
            />
          }
          className=""
        >
          Open in reader
        </Button>
      ) : undefined,
    stickyMetadataFooter: props.renderMode === "single-note-card" || undefined,
    footerHeader: hasLocalSaveFailed ? (
      <div
        role="presentation"
        data-feature-part="UnsavedNoteCardFooterHeader"
        className="flex items-center justify-between gap-3 p-2"
        data-testid="notes-list-unsaved-note-card-footer"
        data-result-card-interactive="true"
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div data-feature-part="UnsavedNoteCardFooterText" className="min-w-0">
          There was an issue saving your note. We saved it to local storage so
          you can retry
        </div>
        <Button
          variant="outline"
          size="default"
          aria-label="Retry saving note"
          loading={state.unsavedNotesRetryState === "running"}
          onClick={(event) => {
            event.stopPropagation();
            void logic.retryUnsavedNotes([note.id]);
          }}
        >
          {"Retry"}
        </Button>
      </div>
    ) : preservedLocalDraft && viewLogic ? (
      <div
        role="presentation"
        data-feature-part="UnsavedNoteCardFooterHeader"
        className="flex flex-col gap-2 p-2"
        data-testid="notes-list-preserved-local-draft-footer"
        data-result-card-interactive="true"
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            data-feature-part="UnsavedNoteCardFooterText"
            className="min-w-0 break-words"
          >
            A local backup of this note differs from the saved version.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="default"
              aria-expanded={isPreservedDraftExpanded}
              onClick={(event) => {
                event.stopPropagation();
                viewLogic.togglePreservedLocalNoteDraft(note.id);
              }}
            >
              {isPreservedDraftExpanded ? "Hide local copy" : "View local copy"}
            </Button>
            <Button
              variant="outline"
              size="default"
              onClick={(event) => {
                event.stopPropagation();
                void viewLogic.copyPreservedLocalNoteDraft(
                  note.id,
                  preservedLocalDraft.text,
                );
              }}
            >
              {isPreservedDraftCopied ? "Copied" : "Copy text"}
            </Button>
          </div>
        </div>
        {isPreservedDraftExpanded ? (
          <div
            data-testid="notes-list-preserved-local-draft-text"
            className="border-t border-border pt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground"
          >
            {preservedLocalDraft.text || "Empty local backup"}
          </div>
        ) : null}
        {preservedDraftCopyError ? (
          <div className="text-sm text-destructive">
            {preservedDraftCopyError}
          </div>
        ) : null}
      </div>
    ) : undefined,
    onDelete: canEditNote ? () => logic.deleteNote(note.id) : undefined,
    customActionItems: canEditNote ? (
      <NotePrivacyDesktopAction note={note} logic={logic} />
    ) : undefined,
    customMobileActionItems: canEditNote ? (
      <NotePrivacyMobileAction note={note} logic={logic} />
    ) : undefined,
  };
}

export function isNotesListResultEntityEditable(params: {
  entity: SearchResultEntity;
  canEditSelectedSource: boolean;
  currentUserId: string | undefined;
}): boolean {
  const { entity, canEditSelectedSource, currentUserId } = params;
  return (
    entity.type === "annotation" &&
    canEditSelectedSource &&
    isAnnotationOwnedByCurrentUser(entity as AnnotationEntity, currentUserId)
  );
}
