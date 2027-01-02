import type { GlobalReader } from "@/features/core/logic/global-reader";
import type {
  LogicPluginLifecycle,
  TaskState,
} from "@app/common/features/core/logic/logic";
import type { SharedNoteSourceListItem } from "@app/common/features/sharing/types";

export interface PageNoteSourcesState {
  pageId: string | null;
  sources: SharedNoteSourceListItem[];
  loadState: TaskState;
  loadError: string | null;
}

export interface PageNoteSourcesGlobalPluginInterface extends LogicPluginLifecycle {
  reset(): void;
  readonly reader: GlobalReader<
    PageNoteSourcesState,
    never,
    {
      clear(): void;
      retry(contentId: string, externalId: string): void;
      /** Keeps the newer sources that a Notes list of this page loaded or changed. */
      replace(pageId: string, sources: SharedNoteSourceListItem[]): void;
      preload(
        pageId: string,
        externalId: string | null | undefined,
        sources: SharedNoteSourceListItem[],
      ): void;
    }
  >;
}

export type NotesSourceSelection =
  | {
      type: "my";
    }
  | {
      type: "sharedResource";
      sharedResourceId: string;
    };

export interface NotesListSourceContext {
  publicNoteId?: string;
  publicToken?: string;
  sharedResourceId?: string;
  authorUserIds?: string[];
}

export type NotesSidebarSection = "notes" | "namedEntities";

export type AnnotationRelatedAnnotationsFilter = "replies" | "quotes";

export const DEFAULT_NOTES_EDITOR_ID = "notes-list-new";

export type {
  Props as NotesListProps,
  NotesSidebarSurfaceProps,
} from "./ui/notes-list-props";
