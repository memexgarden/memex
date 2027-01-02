import type { Effect } from "effect";
import type {
  PageContentRetrieval,
  FetchedPublicUrlContent,
  EnrichContentOperations,
} from "../types";
import type {
  PageInteractionsRuntimeWorkflow,
  TranscribeSavedContentMedia,
} from "../../core/handlers/page-interactions-workflow-types";
import type {
  SaveContentBulkImportItemResult,
  SaveContentBulkImportItemRun,
} from "../utils/run-save-content-bulk-import-item";
import type { ContentProcessingWorkflow } from "../../core/handlers/content-processing-workflow";
import type {
  SaveContentInput,
  SaveContentOutput,
  SaveContentUrlInput,
  SaveContentUrlOutput,
  SaveContentItemInput,
  SaveContentBatchInput,
  SaveContentBatchOutput,
  SaveContentReceiptOutput,
  ProcessQueuedSaveContentBulkImportItemInput,
  ProcessQueuedSaveContentBulkImportItemOutput,
  RetryFailedSaveContentProcessingRequestInput,
  DeleteContentEntityInput,
  DeleteContentEntityOutput,
  GetContentEntitiesInput,
  GetContentEntitiesOutput,
  GetContentReferencesInput,
  GetContentReferencesOutput,
  GetPdfSearchSnippetsInput,
  GetPdfSearchSnippetsOutput,
  GetPdfViewerSourceInput,
  GetPdfViewerSourceOutput,
  PatchContentEntityMetadataInput,
  PatchContentEntityMetadataOutput,
  PreparePdfSourceUploadInput,
  PreparePdfSourceUploadOutput,
  PrefetchedXPost,
  SaveContentByUrlInput,
  SaveContentByUrlOutput,
  SaveUserLibraryEntryInput,
  SaveUserLibraryEntryOutput,
  SetAnnotationPrivateInput,
  SetAnnotationPrivateOutput,
} from "@app/common/features/page-interactions/handlers/types";
import type {
  TagEntity,
  ContentEntity,
} from "@app/common/features/page-interactions/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import type {
  findReusableSavedPage,
  SavedPage,
} from "../utils/find-reusable-saved-page";
import type { PageInteractionsServiceInterface } from "../services/types";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { EnrichContentOutput } from "@app/common/features/cloud-functions/services/types";

export type UrlSaveOperations = {
  /** The copy of the page in the library of the user, when no download is needed. */
  findReusableSavedPage: (
    input: Omit<Parameters<typeof findReusableSavedPage>[0], "deps">,
  ) => ReturnType<typeof findReusableSavedPage>;
  retrievePage: PageContentRetrieval["retrieve"];
  buildSavePayloadFromUrlInput: PageInteractionsRuntimeWorkflow["urlSave"]["buildSavePayloadFromUrlInput"];
  patchProcessingResult: (
    input: Omit<
      Parameters<ContentProcessingWorkflow["patchContentProcessingResult"]>[0],
      "deps"
    >,
  ) => ReturnType<ContentProcessingWorkflow["patchContentProcessingResult"]>;
  readMemexV1HtmlFallback: PageInteractionsRuntimeWorkflow["readMemexV1HtmlFallback"];
  save: (
    input: SaveContentInputInternal,
    savedPage: SavedPage | null,
  ) => Effect.Effect<CoreSaveContentOutput, unknown>;
};

/** A stored save names the share whose link it came with, never the link. */
export type StoredShareAccess = { grantedShareId?: string };

export type SaveContentInputInternal = SaveContentInput &
  StoredShareAccess & {
    relatedContentIds?: string[];
    skipFetchHydration?: boolean;
    requireSharedWebPage?: boolean;
    /** Fails the save of a page whose content cannot be obtained. */
    requirePageContent?: boolean;
    /** Processes the page after an older request, which can have read it empty, instead of not at all. */
    fillsPageWithoutContent?: boolean;
    tags?: string[];
    tag_ids?: TagEntity["id"][];
    linkedInQuoteAncestorUrls?: string[];
    /** The caller needs this post only, so its quoted post follows later. */
    savesQuoteLater?: boolean;
  };

export type CoreSaveContentOutput = SaveContentOutput & {
  tags?: TagEntity[];
};

export type SaveContentWorkflowPorts = {
  saveContentEntity: SaveContentEntityOperation;
  saveContentEntityWithProcessingRequest: SaveContentEntityWithProcessingRequestOperation;
  fetchPublicUrlContent: FetchPublicUrlContentOperation;
  fetchPublicWebPageContent: FetchPublicWebPageContentOperation;
};

export type SaveContentEntityOperation = {
  (
    payload: SaveContentUrlInput,
    deps: FunctionHandlerDeps,
    options?: { source?: string },
  ): Promise<SaveContentUrlOutput>;
  (
    payload: SaveContentInputInternal,
    deps: FunctionHandlerDeps,
    options?: { source?: string },
  ): Promise<SaveContentOutput>;
};

export type SaveContentEntityWithProcessingRequestOperation = (params: {
  payload: SaveContentItemInput;
  deps: FunctionHandlerDeps;
  processingRequestId: string;
  /** How long the save may wait for the request that it names, at most. */
  waitForRequestMs?: number;
}) => Promise<SaveContentOutput | SaveContentUrlOutput>;

export type FetchPublicUrlContentOperation = (params: {
  url: string;
  service: PageInteractionsServiceInterface;
  logger: LoggerServiceInterface;
  ignoreConfiguredPrivateHosts?: boolean;
}) => Effect.Effect<FetchedPublicUrlContent, unknown>;

export type FetchPublicWebPageContentOperation = (params: {
  url: string;
  service: PageInteractionsServiceInterface;
  logger: LoggerServiceInterface;
}) => Effect.Effect<
  {
    html: string;
    title?: string;
    description?: string;
    image_url?: string;
    published_at?: number;
  },
  unknown
>;

export type SaveContentOperations = {
  saveContentBatch: (params: {
    payload: SaveContentBatchInput;
    deps: FunctionHandlerDeps;
  }) => Promise<SaveContentBatchOutput>;
  saveContentEntity: {
    (
      payload: SaveContentUrlInput,
      deps: FunctionHandlerDeps,
      options?: SaveContentEntityOptions,
    ): Promise<SaveContentUrlOutput>;
    (
      payload: SaveContentInputInternal,
      deps: FunctionHandlerDeps,
      options?: SaveContentEntityOptions,
    ): Promise<SaveContentOutput>;
  };
  saveContentEntityFunction: {
    (
      payload: SaveContentItemInput & { responseMode: "receipt" },
      deps: FunctionHandlerDeps,
    ): Promise<SaveContentReceiptOutput>;
    (
      payload: SaveContentUrlInput,
      deps: FunctionHandlerDeps,
    ): Promise<SaveContentUrlOutput>;
    (
      payload: SaveContentInput,
      deps: FunctionHandlerDeps,
    ): Promise<SaveContentOutput>;
    (
      payload: ProcessQueuedSaveContentBulkImportItemInput,
      deps: FunctionHandlerDeps,
    ): Promise<ProcessQueuedSaveContentBulkImportItemOutput>;
    (
      payload: SaveContentBatchInput,
      deps: FunctionHandlerDeps,
    ): Promise<SaveContentBatchOutput>;
    (
      payload: RetryFailedSaveContentProcessingRequestInput,
      deps: FunctionHandlerDeps,
    ): Promise<SaveContentOutput>;
  };
};

export type SaveContentEntityOptions = {
  source?: string;
  /** The save that contains this one checked its share and its targets. */
  isAuthorized?: boolean;
  /**
   * For a save that a client asked for. Work that already holds a save must
   * not wait, because it could wait for itself.
   */
  waitsForSameItem?: boolean;
};

export interface AnnotationSaveLogicInterface {
  saveAnnotationContentEntity(params: {
    payload: SaveContentInputInternal;
    userId: string | null;
    processingRequestId?: string;
    saveContentEntity: Parameters<
      AnnotationSaveOperations["resolveReferences"]
    >[0]["saveContentEntity"];
    operations: AnnotationSaveOperations;
  }): Effect.Effect<SaveContentOutput, unknown>;
}

export type AnnotationSaveOperations = {
  resolveReferences: PageInteractionsRuntimeWorkflow["resolveUnsavedReferencesForSave"];
  listClosedSegmentPages: (params: {
    payload: SaveContentInputInternal;
    userId: string;
    noteReferenceIds: string[];
  }) => Effect.Effect<string[], unknown>;
  completeStage: WithoutHandlerDeps<
    ContentProcessingWorkflow["markContentProcessingStageCompleted"]
  >;
  completePipeline: WithoutHandlerDeps<
    ContentProcessingWorkflow["markContentProcessingPipelineCompleted"]
  >;
  waitForStage: WithoutHandlerDeps<
    ContentProcessingWorkflow["waitForContentProcessingStage"]
  >;
  invokeEnrichment: WithoutHandlerDeps<
    EnrichContentOperations["invokeEnrichContentFunction"]
  >;
  scheduleEnrichment: WithoutHandlerDeps<
    PageInteractionsRuntimeWorkflow["scheduleEnrichContentInvocation"]
  >;
};

export type WithoutHandlerDeps<Operation extends (input: never) => unknown> = (
  input: Omit<Parameters<Operation>[0], "deps">,
) => ReturnType<Operation>;

export interface DeleteContentEntityLogicInterface {
  execute(params: {
    input: DeleteContentEntityInput;
    userId: string | null;
  }): Promise<DeleteContentEntityOutput>;
}

export interface FetchPdfProxyLogicInterface {
  execute(input: {
    sourceUrl: URL;
    rangeHeader: string | null;
  }): Effect.Effect<{ response: Response; sourceUrl: URL }, unknown>;
}

export interface GetContentEntitiesLogicInterface {
  execute(params: {
    input: GetContentEntitiesInput;
    userId: string | null;
    filterShownInSharedKeywordViews?: (
      userId: string,
      contentEntityIds: string[],
    ) => Effect.Effect<string[], unknown>;
  }): Effect.Effect<GetContentEntitiesOutput, unknown>;
}

export interface GetContentReferencesLogicInterface {
  getReferences(params: {
    input: GetContentReferencesInput;
    userId: string | null;
  }): Effect.Effect<GetContentReferencesOutput, unknown>;
  getReferencedContent(params: {
    input: GetContentReferencesInput;
    userId: string | null;
  }): Effect.Effect<GetContentReferencesOutput, unknown>;
}

export interface GetPdfSearchSnippetsLogicInterface {
  execute(params: {
    input: GetPdfSearchSnippetsInput;
    userId: string | null;
  }): Effect.Effect<GetPdfSearchSnippetsOutput, unknown>;
}

export interface GetPdfViewerSourceLogicInterface {
  execute(
    params: PdfViewerSourceOperation,
  ): Effect.Effect<GetPdfViewerSourceOutput, unknown>;
}

export type PdfViewerSourceOperation = {
  input: GetPdfViewerSourceInput;
  userId: string | null;
  resolvePublicSharedAccessContext: (
    publicToken: string,
  ) => ReturnType<
    FunctionHandlerDeps["sharingAccessWorkflow"]["resolvePublicSharedAccessContextEffect"]
  >;
  isContentIdWithinSharedLibraryEntryReadScope: (
    input: Omit<
      Parameters<
        FunctionHandlerDeps["sharingAccessWorkflow"]["isContentIdWithinSharedLibraryEntryReadScope"]
      >[0],
      "deps"
    >,
  ) => Effect.Effect<boolean, unknown>;
  getPublicStorageUrl: (signedUrl: string) => string | null;
};

export interface MemexV1WebHtmlFallbackLogicInterface {
  readForFailedFetch(params: {
    userId: string | null;
    processingRequestId?: string;
    url: string;
    error: unknown;
  }): Effect.Effect<
    { html: string; sourceId: string; fetchError: string } | null,
    unknown
  >;
}

export interface PatchContentEntityMetadataLogicInterface {
  execute(params: {
    input: PatchContentEntityMetadataInput;
    userId: string | null;
    syncSearchContentUserIds: (
      contentId: string,
    ) => Effect.Effect<void, unknown>;
  }): Promise<PatchContentEntityMetadataOutput>;
}

export interface PdfSaveLogicInterface {
  normalizeSelectorExternalId(
    entity: Partial<ContentEntity>,
  ): Promise<Partial<ContentEntity>>;
  uploadInlineSource(params: {
    userId: string;
    pdfSource?: SaveContentInput["pdfSource"];
  }): Promise<SaveContentInput["pdfSourceStorage"] | undefined>;
}

export interface PreparePdfSourceUploadLogicInterface {
  execute(params: {
    input: PreparePdfSourceUploadInput;
    userId: string | null;
  }): Promise<PreparePdfSourceUploadOutput>;
}

export interface ReferencedContentSaveLogicInterface {
  resolveUnsavedReferencesForSave(params: {
    payload: SaveContentInputInternal;
    userId: string;
    saveContentEntity: SaveReferencedContent;
  }): Promise<{
    payload: SaveContentInputInternal;
    savedReferenceEntities: ContentEntity[];
  }>;
  saveQuotedLinkedInPostViaSaveFlow(params: {
    quotedPostUrl?: string;
    parentPostUrl?: string;
    parentPostExternalId?: string;
    ancestorPostUrls?: string[];
    savesQuoteLater?: boolean;
    saveContentEntity: SaveReferencedContent;
  }): { save: () => Promise<SaveContentOutput> } | null;
  /** The id is deterministic, so the quoting post can name it at once. */
  saveQuotedTweetViaSaveFlow(params: {
    quotedTweetExternalId?: string;
    parentTweetExternalId: string;
    savesQuoteLater?: boolean;
    saveContentEntity: SaveReferencedContent;
    parentPrefetchedXPost?: PrefetchedXPost;
  }): {
    contentEntityId: string;
    save: () => Promise<SaveContentOutput>;
  } | null;
}

/** Saves a content item that another content item refers to. */
export type SaveReferencedContent = (
  payload: SaveContentInputInternal,
) => Promise<SaveContentOutput>;

export type SaveBatch = {
  payload: SaveContentBatchInput;
  queued: boolean;
  checkItem?: (
    id: string,
    index: number,
  ) => Effect.Effect<
    void,
    Extract<SaveContentBatchOutput["results"][number], { ok: false }>
  >;
};
export interface SaveContentBatchLogicInterface {
  saveContentEntityBatch(
    batch: SaveBatch,
    runtime: SaveBatchQueueRuntime,
    saveContentEntity: SaveBatchItem,
  ): Effect.Effect<SaveContentBatchOutput, unknown>;
  processQueuedSaveContentBulkImportItem(
    params: SaveContentBulkImportItemRun,
  ): Effect.Effect<SaveContentBulkImportItemResult, unknown>;
  refreshSaveContentBulkImportParent(params: {
    operations: Pick<
      SaveBatchProcessingOperations,
      "completePipeline" | "patchResult"
    >;
    parentRequestId: string;
  }): Effect.Effect<void, unknown>;
  saveContentEntityReceipt(
    payload: SaveContentItemInput,
    runtime: {
      userId: FunctionHandlerDeps["userId"];
      createTurn: SaveBatchProcessingOperations["createTurn"];
      backgroundTaskTracker: FunctionHandlerDeps["backgroundTaskTracker"];
      save: (input: {
        payload: SaveContentItemInput;
        processingRequestId: string;
      }) => ReturnType<SaveContentEntityWithProcessingRequestOperation>;
    },
  ): Effect.Effect<SaveContentReceiptOutput, unknown>;
}

export type SaveBatchQueueRuntime = Pick<
  SaveBatchProcessingOperations,
  | "completePipeline"
  | "createItemTurn"
  | "createRequest"
  | "failStage"
  | "patchResult"
> & {
  userId: FunctionHandlerDeps["userId"];
};

export type SaveBatchProcessingOperations = {
  createTurn: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["createSaveRequestTurn"]
  >;
  createRequest: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["createContentProcessingRequest"]
  >;
  createItemTurn: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["createImportItemTurn"]
  >;
  completePipeline: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["markContentProcessingPipelineCompleted"]
  >;
  patchResult: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["patchContentProcessingResult"]
  >;
  failStage: SaveBatchProcessingOperation<
    ContentProcessingWorkflow["failCurrentContentProcessingStage"]
  >;
};

export type SaveBatchProcessingOperation<
  Operation extends (input: never) => unknown,
> = (input: Omit<Parameters<Operation>[0], "deps">) => ReturnType<Operation>;

export type SaveBatchItem = (
  payload: SaveContentItemInput,
) => Promise<Pick<SaveContentOutput, "entity" | "isNew">>;

export type SaveQueuedItem = (
  input: Omit<
    Parameters<SaveContentEntityWithProcessingRequestOperation>[0],
    "deps"
  > & {
    userId: FunctionHandlerDeps["userId"];
  },
) => ReturnType<SaveContentEntityWithProcessingRequestOperation>;

export interface SaveContentByUrlLogicInterface {
  execute(params: {
    input: SaveContentByUrlInput;
    saveContent: (input: SaveContentUrlInput) => Promise<SaveContentUrlOutput>;
  }): Promise<SaveContentByUrlOutput>;
}

export interface SaveEnrichmentLogicInterface {
  scheduleEnrichContentInvocation(params: {
    runtime: SaveEnrichmentRuntime;
    contentEntityId: string;
    contentType: string;
    reason: "insert" | "update";
    skipMediaTranscription?: boolean;
    deferIndexing?: boolean;
    deferProcessingStageCompletion?: boolean;
    skipBilling?: boolean;
    processingRequestId?: string;
    takeId?: string;
    afterEnrichment?: (result: EnrichContentOutput) => Promise<void>;
  }): void;
  scheduleDirectIndexContentInvocation(params: {
    runtime: SaveIndexingRuntime;
    contentEntityId: string;
    contentType: string;
    force?: boolean;
    processingRequestId?: string;
  }): void;
}

export type SaveEnrichmentRuntime = SaveIndexingRuntime & {
  invokeEnrich: (
    params: Omit<
      Parameters<EnrichContentOperations["invokeEnrichContentFunction"]>[0],
      "deps"
    >,
  ) => ReturnType<EnrichContentOperations["invokeEnrichContentFunction"]>;
};

export type SaveIndexingRuntime = {
  userId: FunctionHandlerDeps["userId"];
  backgroundTaskTracker: FunctionHandlerDeps["backgroundTaskTracker"];
  /** Marks the request as live in every process while the work runs. */
  holdRequest: <A, E>(
    requestId: string | undefined,
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
  indexContent: (
    payload: Parameters<PageInteractionsRuntimeWorkflow["indexContent"]>[0],
  ) => ReturnType<PageInteractionsRuntimeWorkflow["indexContent"]>;
};

export interface SaveTagsLogicInterface {
  resolveRequestedSaveTags(params: {
    userId: string;
    payload: Pick<SaveContentInputInternal, "tags" | "tag_ids">;
  }): Effect.Effect<TagEntity[], unknown>;
}

export type LibraryEntrySaveInput = SaveUserLibraryEntryInput & {
  sharedResourceId?: string;
  publicToken?: string;
};

export interface SaveUserLibraryEntryLogicInterface {
  execute(params: {
    input: LibraryEntrySaveInput;
    isOpenThroughShare: (
      userId: string,
      contentId: string,
    ) => Effect.Effect<boolean, unknown>;
    userId: string | null;
    syncSearchContentUserIds: (
      contentId: string,
    ) => Effect.Effect<void, unknown>;
    syncSocialTargets: (
      postId: string,
      libraryId: string,
      tweet?: Record<string, unknown>,
    ) => Promise<void>;
  }): Effect.Effect<SaveUserLibraryEntryOutput, unknown>;
}

export type SavedContentMediaTranscription =
  | {
      status: "completed" | "already-completed" | "empty";
      transcriptTextLength: number;
      segmentCount: number;
      usedUrl?: string;
      language?: string | null;
      duration?: number | null;
    }
  | { status: "superseded"; reason: string };

export interface SavedContentMediaLogicInterface {
  transcribeAndPersistContentMedia(params: {
    userId: string | null;
    transcribe: TranscribeSavedContentMedia;
    contentEntityId: string;
    contentType: string;
    mediaIndex: number;
    urls: string[];
    skipBilling?: boolean;
    processingRequestId?: string;
  }): Effect.Effect<SavedContentMediaTranscription, unknown>;
}

export interface SetAnnotationPrivateLogicInterface {
  execute(params: {
    input: SetAnnotationPrivateInput;
    userId: string | null;
    syncSearchContentUserIds: (
      contentId: string,
    ) => Effect.Effect<void, unknown>;
  }): Promise<SetAnnotationPrivateOutput>;
}

export interface UrlSaveLogicInterface {
  saveContentUrl(params: {
    payload: SaveContentUrlInput;
    userId: string | null;
    processingRequestId?: string;
    operations: UrlSaveOperations;
  }): Effect.Effect<SaveContentUrlOutput, unknown>;
}
