import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import { cacheRead } from "@/features/core/utils/cache-read";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import {
  lazyEditorVoiceInput,
  preloadLazyUIModule,
  reportLazyLoadErrorOnce,
} from "@/features/core/live/ui/lazy-ui-modules";
import type { EditorVoiceInputController } from "../types";

interface VoiceRecorderLoadInputs {
  startRecording: EditorVoiceInputController["startRecording"];
}

type VoiceRecorderLoadDeps = {
  bgModules: Pick<ExtUIContextType["bgModules"], "errorHandling">;
  initialInputs: VoiceRecorderLoadInputs;
};

/**
 * Starts a chat recording once its footer is loaded, because the footer has
 * the only controls that stop a recording.
 */
export class VoiceRecorderLoadLogic extends Logic<
  VoiceRecorderLoadDeps,
  { startState: TaskState; startError: string | null }
> {
  constructor(deps: VoiceRecorderLoadDeps) {
    super({ deps, initialState: { startState: "pristine", startError: null } });
  }

  preload = (): void =>
    preloadLazyUIModule(lazyEditorVoiceInput, this.reportLoadError);

  start = async (): Promise<void> => {
    if (lazyEditorVoiceInput.getLoaded() != null) {
      return this.currentInputs.startRecording();
    }
    if (this.state.startState === "running") return;
    const { signal } = this;
    await this.executeTask("start", () =>
      cacheRead(() => lazyEditorVoiceInput.load()).pipe(
        Effect.tapError((error) =>
          Effect.sync(() =>
            reportLazyLoadErrorOnce(error, this.reportLoadError),
          ),
        ),
      ),
    );
    if (signal.aborted || lazyEditorVoiceInput.getLoaded() == null) return;
    await this.currentInputs.startRecording();
  };

  private readonly reportLoadError = (error: unknown): void =>
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "voice-input:load-recorder", errorClass: "red" },
    });
}
