import { Logic } from "@app/common/features/core/logic/logic";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type {
  ExtUIContextType,
  ExtUIEvent,
} from "@/features/core/live/ui/types";
import { getMentionedContentIds } from "@/features/core/utils/mentioned-content-ids";
import { DEFAULT_NOTES_EDITOR_ID } from "@/features/notes-list/types";
import type { EditorOperation } from "../utils/editor-command-types";
import type { DashboardRouteActions } from "../types";

const NOTES_EDITOR_ID_PREFIX = "notes-list-";

type PageChange = Extract<ExtUIEvent, { type: "pageReplaced" }>;

interface DashboardVideoChangeInputs {
  dashboard: Pick<
    DashboardRouteActions,
    "getNotesContentStack" | "showNotesOfPage" | "stayOnNotesOf"
  >;
  unpinTranscript: (videoId: string) => void;
  isNotesOpen: boolean;
}

interface DashboardVideoChangeState {
  changeCount: number;
  /** The new editor of open notes leaves the keys to the player. */
  keepsFocusOnPage: boolean;
}

export interface DashboardVideoChangeDeps {
  globalLogic: Pick<
    ExtUIContextType["globalLogic"],
    | "acknowledgePendingEditorCommands"
    | "addContentEntitiesToCache"
    | "enqueuePendingEditorCommand"
    | "getEditor"
    | "getEditorRefs"
    | "getPendingEditorCommands"
    | "state"
  >;
  events: ExtUIContextType["events"];
  initialInputs: DashboardVideoChangeInputs;
}

/**
 * A site such as YouTube opens another page without a page load, and the
 * sidebar stays open. Its notes follow the page. This moves its transcript to
 * the new video. A note that is not saved never goes to another page: it stays
 * open on its own page, and on a video it waits until that video opens again.
 */
export class DashboardVideoChangeLogic extends Logic<
  DashboardVideoChangeDeps,
  DashboardVideoChangeState
> {
  private readonly noteDrafts = new Map<string, EditorOperation[]>();

  constructor(deps: DashboardVideoChangeDeps) {
    super({ deps, initialState: { changeCount: 0, keepsFocusOnPage: false } });
  }

  protected async onInitialize(): Promise<void> {
    this.listen(this.deps.events, (event) => {
      if (event.type === "pageReplaced") this.changePage(event);
    });
  }

  protected onInputsChange(): void {
    // Notes that the person opens later take the focus again.
    if (!this.currentInputs.isNotesOpen && this.state.keepsFocusOnPage) {
      this.setState({ keepsFocusOnPage: false });
    }
  }

  private changePage({ earlier, pageKey, videoId }: PageChange): void {
    const { dashboard, isNotesOpen, unpinTranscript } = this.currentInputs;
    if (earlier.videoId && earlier.videoId !== videoId)
      unpinTranscript(earlier.videoId);
    const stack = dashboard.getNotesContentStack();
    const [shownId, openNoteId] = stack;
    const showsOtherItem =
      shownId != null && !earlier.contentIds.includes(shownId);
    // A reply belongs to its note, not to the page.
    const hasReplyDraft = openNoteId != null && this.hasNoteDraft();
    // The text of a saved note in edit would be lost.
    const editedNoteIds = this.getSavedNoteIdsInEdit();
    // Some sites change their address while the person types or scrolls.
    const hasNewNoteOutsideVideo =
      earlier.videoId == null &&
      videoId == null &&
      pageKey !== earlier.pageKey &&
      this.hasNoteDraft();
    if (
      showsOtherItem ||
      hasReplyDraft ||
      hasNewNoteOutsideVideo ||
      editedNoteIds.length > 0
    ) {
      // The page change emptied the cache, and a save needs the content.
      this.deps.globalLogic.addContentEntitiesToCache(
        [...earlier.contentIds, ...stack, ...editedNoteIds].flatMap(
          (id) => (id && earlier.contentEntities[id]) || [],
        ),
      );
      const [earlierPageId] = earlier.contentIds;
      if (stack.at(-1) == null && earlierPageId)
        dashboard.stayOnNotesOf(earlierPageId);
      return;
    }

    const draft = this.takeNoteDraft(earlier.contentEntities);
    if (draft.length > 0) {
      this.noteDrafts.set(this.getDraftKey(earlier), draft);
    }
    if (pageKey !== earlier.pageKey) dashboard.showNotesOfPage();
    this.returnNoteDraft(this.getDraftKey({ pageKey, videoId }));
    // A new key replaces the note editor, which then takes its draft.
    this.setState({
      changeCount: this.state.changeCount + 1,
      keepsFocusOnPage: isNotesOpen,
    });
  }

  /** The next account must not see the text. */
  private getDraftKey({
    pageKey,
    videoId = pageKey,
  }: Pick<PageChange, "pageKey" | "videoId">): string {
    return `${this.deps.globalLogic.state.user?.id}:${videoId}`;
  }

  private getSavedNoteIdsInEdit(): string[] {
    return Object.entries(this.deps.globalLogic.getEditorRefs()).flatMap(
      ([id, ref]) =>
        id.startsWith(NOTES_EDITOR_ID_PREFIX) &&
        id !== DEFAULT_NOTES_EDITOR_ID &&
        ref?.isEditable()
          ? [id.slice(NOTES_EDITOR_ID_PREFIX.length)]
          : [],
    );
  }

  private hasNoteDraft(): boolean {
    const { globalLogic } = this.deps;
    return (
      globalLogic.getPendingEditorCommands(DEFAULT_NOTES_EDITOR_ID).length >
        0 || globalLogic.getEditor(DEFAULT_NOTES_EDITOR_ID)?.isEmpty() === false
    );
  }

  private takeNoteDraft(
    contentEntities: Readonly<Record<string, ContentEntity>>,
  ): EditorOperation[] {
    const { globalLogic } = this.deps;
    const waiting = globalLogic.getPendingEditorCommands(
      DEFAULT_NOTES_EDITOR_ID,
    );
    if (waiting.length > 0) {
      globalLogic.acknowledgePendingEditorCommands(
        DEFAULT_NOTES_EDITOR_ID,
        waiting.flatMap(({ id }) => id ?? []),
      );
      return waiting.flatMap(({ operations }) => operations);
    }
    const editor = globalLogic.getEditor(DEFAULT_NOTES_EDITOR_ID);
    if (!editor || editor.isEmpty()) return [];
    const content = editor.getEditorJSONState();
    return [
      {
        type: "setDocumentContent",
        content,
        contentEntities: getMentionedContentIds(content).flatMap(
          (id) => contentEntities[id] ?? [],
        ),
      },
    ];
  }

  private returnNoteDraft(draftKey: string): void {
    const operations = this.noteDrafts.get(draftKey);
    if (!operations) return;
    this.noteDrafts.delete(draftKey);
    this.deps.globalLogic.enqueuePendingEditorCommand(DEFAULT_NOTES_EDITOR_ID, {
      target: "notes",
      operations,
    });
  }
}
