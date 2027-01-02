import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { getUIFrontendRuntime } from "@/features/core/live/ui/frontend-app-runtime";
import type { HighlightUserBubbleContext } from "@/features/annotations/types";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type { OptionsScriptEvent } from "@/features/core/live/options-script/events";
import type { OptionsScriptRemoteInterface } from "@/features/core/live/options-script/types";
import type { SaveContentUnsavedReference } from "@app/common/features/page-interactions/handlers/types";
import type {
  ContentEntity,
  PdfContentEntity,
} from "@app/common/features/page-interactions/types";
import type { CachedContentEntity, ExtGlobalUIState } from "../types";
import { BaseGlobalUILogic } from "./base-global-ui-logic";
import type { TaskState } from "@app/common/features/core/logic/logic";
import { taskResult } from "@/features/core/utils/task-result";
import { AccountChangedError } from "@/features/core/utils/require-current-account";
import {
  entityMayNeedSaving,
  pdfMayNeedSaving,
  resolveCurrentContentEntity,
} from "@/features/core/utils/content-entity-cache";
import { getBaseGlobalUIInitialState } from "./global-ui-initial-state";
import type {
  ExtUIProps,
  ExtUIDependencies,
  ExtUIPlugins,
} from "./global-ui-logic-types";
import { savePdfUrlToLibrary } from "@/features/global-ui-state/utils/save-pdf-url";

export interface OptionsScriptGlobalUIState extends ExtGlobalUIState {
  savePdfState: TaskState;
  savePdfError: string | null;
}

export interface OptionsScriptPlugins extends ExtUIPlugins {}

export interface Dependencies extends ExtUIDependencies {
  disposeDemoContext?: () => Promise<void>;
  uiCapabilities?: ExtUICapabilities;
}

export interface Props extends ExtUIProps {}

type PdfUnsavedReferenceProvider =
  Effect.Effect<SaveContentUnsavedReference | undefined, unknown> | undefined;

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

export class OptionsScriptGlobalUILogic extends BaseGlobalUILogic<
  Dependencies,
  OptionsScriptGlobalUIState,
  OptionsScriptEvent,
  OptionsScriptRemoteInterface,
  OptionsScriptPlugins,
  Props
> {
  protected getHighlightUserBubbleContext(): HighlightUserBubbleContext {
    return {
      app: getUIFrontendRuntime(this.deps).app,
      services: this.deps.services,
      bgModules: this.deps.bgModules,
      events: this.events,
      globalLogic: this,
      globalState: this.state,
      uiCapabilities: this.deps.uiCapabilities,
    };
  }

  /** The page of an open tab has its own load, so only the app pages do this. */
  protected getStateWithoutAccountContent(): Partial<ExtGlobalUIState> {
    // An open document that nobody has saved belongs to the tab, not to an
    // account. The next account can still save it. During its save it already
    // shows as saved.
    const { currentContentEntity } = this.state;
    const open = resolveCurrentContentEntity(this.state);
    const kept =
      currentContentEntity &&
      open &&
      (entityMayNeedSaving(open) ||
        this.runningPdfSaves.has(currentContentEntity))
        ? {
            currentContentEntity,
            contentEntities: { [currentContentEntity]: open },
          }
        : { currentContentEntity: undefined, contentEntities: {} };
    return {
      ...kept,
      referencesByContentEntityId: {},
      notesLoadStateByContentEntityId: {},
      publicTokenByContentEntityId: {},
      contentProcessingByEntityId: {},
      savingContentEntityIds: {},
      optimisticSavedContentEntityIds: new Set(),
      visitedSharedLinks: null,
      pendingDeleteContentEntityId: undefined,
      showDeletePageConfirmation: false,
      deletePageState: "pristine",
      twitterClaimDashboardNotice: null,
    };
  }

  private currentPdfUnsavedReferenceProvider: PdfUnsavedReferenceProvider;
  private readonly runningPdfSaves = new Map<
    string,
    Promise<ContentEntity | undefined>
  >();

  constructor(deps: Dependencies & { initialInputs: Props }) {
    const baseState = getBaseGlobalUIInitialState(deps.initialInputs);
    super({
      ...deps,
      initialState: {
        ...baseState,
        savePdfState: "pristine",
        savePdfError: null,
      },
    });
  }

  /** The listeners stop first, also when the demo library fails to close. */
  protected onCleanup(): Promise<void> {
    this.currentPdfUnsavedReferenceProvider = undefined;
    const { disposeDemoContext } = this.deps;
    const stopListeners = cacheRead(() => super.onCleanup());
    return runBoundaryEffect(
      Effect.gen(function* () {
        const stopped = yield* Effect.exit(stopListeners);
        if (disposeDemoContext) yield* cacheRead(disposeDemoContext);
        yield* stopped;
      }),
    );
  }

  private getCurrentPdfUnsavedReference(
    targetContentId: string,
  ): Effect.Effect<SaveContentUnsavedReference | undefined, unknown> {
    return Effect.suspend(
      () =>
        this.currentPdfUnsavedReferenceProvider ?? Effect.succeed(undefined),
    ).pipe(
      Effect.map((reference) =>
        reference?.clientReferenceId === targetContentId
          ? reference
          : undefined,
      ),
    );
  }

  private sendUnsavedPdf(params: {
    contentId: string;
    sourceUrl: string;
    userId: string | undefined;
    isSameAccount: () => boolean;
  }): Effect.Effect<ContentEntity, unknown> {
    const { contentId, isSameAccount, sourceUrl, userId } = params;
    const { pageInteractions } = this.deps.bgModules;
    return Effect.gen({ self: this }, function* () {
      // This step uploads a local PDF, so it can take a long time.
      const unsavedReference =
        yield* this.getCurrentPdfUnsavedReference(contentId);
      if (!isSameAccount())
        return yield* Effect.fail(new AccountChangedError());
      if (!unsavedReference) {
        return yield* attempt(() =>
          savePdfUrlToLibrary({
            url: sourceUrl,
            pageInteractions,
            expectedUserId: userId,
          }),
        );
      }

      const pdfEntity = unsavedReference.entity as Partial<PdfContentEntity>;
      return yield* attempt(() =>
        pageInteractions.saveContentEntity({
          data: {
            ...pdfEntity,
            type: "pdf",
            url: pdfEntity.url ?? sourceUrl,
            source_urls:
              pdfEntity.source_urls ?? (sourceUrl ? [sourceUrl] : undefined),
          },
          ...(unsavedReference.pdfSourceStorage
            ? { pdfSourceStorage: unsavedReference.pdfSourceStorage }
            : {}),
          ...(userId !== undefined && { expectedUserId: userId }),
        }),
      );
    });
  }

  private applySavedPdfCurrentPageEntity(params: {
    previousEntity: CachedContentEntity;
    savedEntity: ContentEntity;
    isShown: boolean;
  }): void {
    const contentEntities = { ...this.state.contentEntities };
    const latestPrevious = contentEntities[params.previousEntity.id];
    const mergedTagIds = Array.from(
      new Set([
        ...(params.savedEntity.tag_ids ?? []),
        ...(latestPrevious?.tag_ids ?? []),
      ]),
    );
    const savedEntity: CachedContentEntity = {
      ...params.savedEntity,
      ...(mergedTagIds.length > 0 ? { tag_ids: mergedTagIds } : {}),
      unsaved: false,
      libraryLookupFailed: undefined,
    };
    if (params.previousEntity.id !== savedEntity.id) {
      if (savedEntity.type === "pdf")
        this.rememberSavedPdf(params.previousEntity.id, savedEntity.id);
      delete contentEntities[params.previousEntity.id];
    }

    contentEntities[savedEntity.id] = savedEntity;

    this.addContentEntitiesToCache([savedEntity]);
    if (!params.isShown) {
      this.setState({ contentEntities });
      return;
    }
    this.currentPdfUnsavedReferenceProvider = undefined;
    this.setState({
      contentEntities,
      currentContentEntity: savedEntity.id,
      pageReadyForStorageOps: true,
    });
    this.emitSharedEvent({
      type: "contentViewerEntityUpdated",
      entity: savedEntity,
    });
  }

  /**
   * Rejects when the save fails: the caller reports the failure. The user
   * saves this page, so the save also completes after it closes. A second call
   * for the same PDF gets the result of the running save. Another PDF starts
   * its own save.
   */
  saveCurrentPage = (): Promise<void> => {
    const id = this.state.currentContentEntity;
    if (!id) return Promise.resolve();
    return this.savePdfById(id).then(() => undefined);
  };

  saveUnsavedPdf(
    contentId: string,
  ): Effect.Effect<ContentEntity | undefined, unknown> {
    return Effect.tryPromise({
      try: () => this.savePdfById(contentId),
      catch: (error) => error,
    });
  }

  private savePdfById(id: string): Promise<ContentEntity | undefined> {
    const running = this.runningPdfSaves.get(id);
    if (running) return running;
    const write = Effect.uninterruptible(this.savePdfEntityEffect(id));
    const save = runBoundaryEffect(
      this.signal.aborted
        ? write
        : taskResult((task) => {
            this.setState({ savePdfState: "pristine" });
            return this.executeTask("savePdf", task);
          }, write),
    ).finally(() => this.runningPdfSaves.delete(id));
    this.runningPdfSaves.set(id, save);
    return save;
  }

  private savePdfEntityEffect(
    targetContentId: string,
  ): Effect.Effect<ContentEntity | undefined, unknown> {
    return Effect.gen({ self: this }, function* () {
      const targetEntity = this.state.contentEntities[targetContentId];
      if (targetEntity?.type !== "pdf") {
        return undefined;
      }
      if (!pdfMayNeedSaving(targetEntity)) {
        return targetEntity;
      }

      const sourceUrl = targetEntity.url?.trim();
      if (!sourceUrl) {
        return yield* Effect.fail(
          new Error("PDF URL is required to save this document"),
        );
      }

      const userId = this.state.user?.id;
      // The user can still load when the save starts.
      const isSameAccount = () =>
        userId === undefined || this.state.user?.id === userId;
      const showUnsaved = (unsaved: boolean) => {
        const latest = this.state.contentEntities[targetEntity.id];
        if (!latest) return;
        this.setState({
          contentEntities: {
            ...this.state.contentEntities,
            [targetEntity.id]: { ...latest, unsaved },
          },
        });
      };

      this.setEntitySaving(targetContentId, true);
      if (targetEntity.unsaved === true) {
        showUnsaved(false);
      }
      return yield* this.withTabBlockingEffect(
        this.sendUnsavedPdf({
          contentId: targetEntity.id,
          sourceUrl,
          userId,
          isSameAccount,
        }),
      ).pipe(
        Effect.flatMap((savedEntity) =>
          isSameAccount()
            ? Effect.try({
                try: () => {
                  this.applySavedPdfCurrentPageEntity({
                    previousEntity: targetEntity,
                    savedEntity,
                    isShown:
                      this.state.currentContentEntity === targetEntity.id,
                  });
                  return savedEntity;
                },
                catch: (error) => error,
              })
            : Effect.fail(new AccountChangedError()),
        ),
        Effect.tapError(() =>
          Effect.sync(() => {
            if (
              targetEntity.unsaved === true &&
              this.state.contentEntities[targetEntity.id]
            ) {
              showUnsaved(true);
            }
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (isSameAccount()) this.setEntitySaving(targetContentId, false);
          }),
        ),
      );
    });
  }

  setCurrentPdfUnsavedReference(reference: PdfUnsavedReferenceProvider): void {
    this.currentPdfUnsavedReferenceProvider = reference;
  }

  protected buildSourceContentUnsavedReferenceForNoteSave(
    targetContentId: string,
  ): Effect.Effect<SaveContentUnsavedReference | undefined, unknown> {
    const cachedReference = super.buildSourceContentUnsavedReferenceForNoteSave(
      targetContentId,
    );
    return Effect.gen({ self: this }, function* () {
      const currentContentEntity = resolveCurrentContentEntity(this.state);
      if (
        this.state.currentContentEntity !== targetContentId ||
        !currentContentEntity ||
        (!entityMayNeedSaving(currentContentEntity) &&
          !this.hasInFlightSourceContentSave(targetContentId))
      ) {
        return undefined;
      }

      const pdfReference =
        currentContentEntity.type === "pdf"
          ? yield* this.getCurrentPdfUnsavedReference(targetContentId)
          : undefined;
      return pdfReference ?? (yield* cachedReference);
    });
  }

  protected clearSourceContentUnsavedReferenceForNoteSave(
    targetContentId: string,
  ): void {
    if (
      this.state.currentContentEntity === targetContentId &&
      !pdfMayNeedSaving(resolveCurrentContentEntity(this.state))
    ) {
      this.currentPdfUnsavedReferenceProvider = undefined;
    }
  }

  remoteInterface: OptionsScriptRemoteInterface = {
    events: this.events,
  };
}
