import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { PdfReaderServiceInterface } from "../types";

interface PdfOpenPromptDeps {
  pdfUrl: string;
  pdfReader: PdfReaderServiceInterface;
  remove(): void;
  reportError(error: unknown, context: string): void;
}

interface PdfOpenPromptState {
  openState: TaskState;
  openError: string | null;
}

/** Offers the PDF of the page in the Memex reader until somebody closes it. */
export class PdfOpenPromptLogic extends Logic<
  PdfOpenPromptDeps,
  PdfOpenPromptState
> {
  constructor(deps: PdfOpenPromptDeps) {
    super({ deps, initialState: { openState: "pristine", openError: null } });
  }

  dismiss = (): void => this.deps.remove();

  open = (): Promise<void> => this.executeTask("open", () => this.openEffect());

  private openEffect(): Effect.Effect<void, unknown> {
    const { pdfReader, pdfUrl, reportError } = this.deps;
    const { signal } = this;
    return pdfReader.open(pdfUrl).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          // The person reads the message, and the cause has the details.
          const cause = error instanceof Error ? error.cause : undefined;
          reportError(cause ?? error, "pdf-open-prompt:open");
        }),
      ),
    );
  }
}
