import { Logic } from "@app/common/features/core/logic/logic";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import type { MemexEditorRef } from "@/features/editor/types";

interface NotesListComposerInputs {
  editorRef: { readonly current: Pick<MemexEditorRef, "isEmpty"> | null };
}

interface NotesListComposerDeps {
  /** Absent where notes are only shown, such as on public pages. */
  setUnsavedInput?: ExtUIContextType["globalLogic"]["setUnsavedInput"];
  initialInputs: NotesListComposerInputs;
}

/** Tells the page whether a reload would lose the text of the new note. */
export class NotesListComposerLogic extends Logic<
  NotesListComposerDeps,
  Record<never, never>
> {
  constructor(deps: NotesListComposerDeps) {
    super({ deps, initialState: {} });
  }

  /** An editor can also start with text, which sends no change. */
  reportUnsavedInput = (): void => {
    this.deps.setUnsavedInput?.(
      this,
      this.currentInputs.editorRef.current?.isEmpty() === false,
    );
  };

  protected async onCleanup(): Promise<void> {
    this.deps.setUnsavedInput?.(this, false);
  }
}
