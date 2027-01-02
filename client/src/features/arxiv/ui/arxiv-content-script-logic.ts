import { Cause, Effect } from "effect";
import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { KeyedSavesPlugin } from "@/features/core/logic/keyed-saves-plugin";
import { connectSiteButtons } from "@/features/core/live/site-buttons/connect-site-buttons";
import type {
  SiteButtonsHost,
  SitePressListener,
} from "@/features/core/live/site-buttons/types";
import { Logic } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { arxivButtons, type ArxivSaveRequest } from "./arxiv-buttons";

/** Answers the buttons that `arxiv-buttons.ts` adds to the page. */
export class ArxivContentScriptLogic extends Logic<
  ContentScriptServicesDeps,
  Record<string, never>,
  never,
  { saves: KeyedSavesPlugin }
> {
  constructor(deps: ContentScriptServicesDeps) {
    super({
      deps,
      initialState: {},
      plugins: { saves: () => new KeyedSavesPlugin() },
    });
  }

  protected override async onInitialize(): Promise<void> {
    this.registerCleanup(
      connectSiteButtons(arxivButtons, {
        document: this.deps.document,
        host: this.host,
        standing: this.deps.siteButtons,
      }),
    );
  }

  private readonly host: SiteButtonsHost<ArxivSaveRequest> = {
    // This Logic is all that a save needs.
    prepare: () => {},
    use: (request, onChange) => this.save(request, onChange),
    openTab: (url) => {
      void runBoundaryEffect(this.openViewerEffect(url));
    },
  };

  private openViewerEffect(url: string): Effect.Effect<void> {
    return Effect.tryPromise({
      try: () => this.deps.bgModules.webExtension.openTab({ url }),
      catch: (error) => error,
    }).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        this.reportFailureEffect(error, "arxiv-open-viewer"),
      ),
    );
  }

  private save(
    { pdfUrl }: ArxivSaveRequest,
    onChange: SitePressListener = () => {},
  ): void {
    if (this.plugins.saves.state.pendingByKey[pdfUrl]) return;
    onChange("running");
    void this.plugins.saves.save(pdfUrl, () =>
      this.savePdfEffect(pdfUrl, onChange).pipe(
        // The save handles its own failures, so only a defect gets here.
        Effect.tapCause((cause) => {
          onChange("failed");
          return this.reportFailureEffect(
            Cause.squash(cause),
            "arxiv-save-pdf",
          );
        }),
      ),
    );
  }

  /** The save and the report of its failure finish also after a stop. */
  private savePdfEffect(
    pdfUrl: string,
    onChange: SitePressListener,
  ): Effect.Effect<void> {
    const { bgModules, readSaveAccount } = this.deps;
    return Effect.gen(function* () {
      const { userId } = yield* readSaveAccount();
      yield* Effect.tryPromise({
        try: () =>
          bgModules.pageInteractions.saveContentEntity({
            data: { url: pdfUrl },
            expectedUserId: userId,
          }),
        catch: (error) => error,
      });
      onChange("done");
    }).pipe(
      Effect.catch((error) => {
        onChange("failed");
        return this.reportFailureEffect(error, "arxiv-save-pdf");
      }),
      Effect.uninterruptible,
    );
  }

  private reportFailureEffect(
    error: unknown,
    context: string,
  ): Effect.Effect<void> {
    return Effect.sync(() =>
      this.deps.bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: { context, errorClass: "yellow" },
      }),
    );
  }
}
