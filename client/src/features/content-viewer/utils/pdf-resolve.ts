import { Effect } from "effect";
import type { CryptoServiceInterface } from "@app/common/features/core/services/types";
import type { PdfContentEntity } from "@app/common/features/page-interactions/types";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import type { PdfSourceServiceInterface } from "../services/types";
import type {
  ViewerDocumentResolution,
  ViewerBackendResolveParams,
} from "../types";
import {
  buildContentViewerFileCacheKey,
  type CachedContentViewerFile,
  type ContentViewerFilesStorageInterface,
} from "./file-cache-key";
import { hashPdfBytesHex } from "./pdf-fingerprint";
import type { GlobalUIReader } from "@/features/global-ui-state/types";
import {
  buildPdfMetadataFromBytes,
  extractPdfMetadata,
  type ExtractedPdfData,
  type PdfMetadataResult,
} from "./pdf-metadata";

const PDF_CONTENT_FILE_TYPE = "application/pdf";

/** A local PDF is not in the cache, so the person must choose the file. */
class LocalFileRequiredError extends Error {}

const pdfStep = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

export type PdfViewerDocument = {
  fingerprint: string;
  pageCount: number;
  getBytes(): Promise<Uint8Array>;
  getMetadata(): Promise<PdfMetadataResult>;
  destroy(): Promise<void>;
};

export type PdfViewerPageInteractions = Pick<
  PageInteractionsBackgroundRemoteInterface,
  "getPdfDocumentData" | "getPdfViewerSourceUrl"
>;

export interface PdfViewerServices {
  crypto: CryptoServiceInterface;
  findSavedPdfInLibrary: GlobalUIReader["findSavedPdfInLibrary"];
  pdfSource: PdfSourceServiceInterface;
  /** The viewer then reads the PDF from its original address. */
  reportSourceUrlFailure(error: unknown): void;
  /** The PDF stays readable, without claiming it is unsaved or saved. */
  reportLibraryLookupFailure?(error: unknown): void;
}

export type PdfViewerResolveParams = ViewerBackendResolveParams<
  PdfViewerPageInteractions,
  PdfViewerServices
>;

function isLocalFilePdfUrl(url: string): boolean {
  return url.startsWith("file://");
}

function uniqueCacheKeys(cacheKeys: string[]): string[] {
  return [...new Set(cacheKeys.filter((cacheKey) => cacheKey.length > 0))];
}

function getContentViewerFilesStorage(
  storage: PdfViewerResolveParams["storage"],
): ContentViewerFilesStorageInterface {
  if (!storage?.contentViewerFiles) {
    throw new Error("Content viewer file storage is unavailable");
  }

  return storage.contentViewerFiles;
}

function buildPdfContentFileCacheKeys(params: {
  contentId?: string | null;
  contentEntity?: PdfContentEntity | null;
  sourceUrls: string[];
}): string[] {
  const contentEntityId = params.contentEntity?.id?.trim() ?? "";
  const contentId = params.contentId?.trim() ?? "";
  const fingerprint =
    params.contentEntity?.canonical_fingerprint?.trim() ??
    params.contentEntity?.external_id?.trim() ??
    "";
  const sourceUrls = params.sourceUrls
    .map((sourceUrl) => sourceUrl.trim())
    .filter((sourceUrl) => sourceUrl.length > 0);

  return uniqueCacheKeys([
    contentId
      ? buildContentViewerFileCacheKey({
          contentType: "pdf",
          scope: "content",
          value: contentId,
        })
      : "",
    contentEntityId
      ? buildContentViewerFileCacheKey({
          contentType: "pdf",
          scope: "content",
          value: contentEntityId,
        })
      : "",
    fingerprint
      ? buildContentViewerFileCacheKey({
          contentType: "pdf",
          scope: "fingerprint",
          value: fingerprint,
        })
      : "",
    ...sourceUrls.map((sourceUrl) =>
      buildContentViewerFileCacheKey({
        contentType: "pdf",
        scope: "source-url",
        value: sourceUrl,
      }),
    ),
  ]);
}

function buildUnsavedPdfEntity(params: {
  sourceUrl: string;
  extracted: ExtractedPdfData;
  libraryLookupFailed?: boolean;
}): PdfContentEntity {
  const now = Date.now();
  const contentId = params.extracted.fingerprint
    ? mapPdfContentIdDeterministicSync({
        fingerprint: params.extracted.fingerprint,
      })
    : generateUUID();
  return {
    id: contentId,
    type: "pdf",
    title: params.extracted.title,
    url: params.sourceUrl,
    authors: params.extracted.authors,
    keywords: params.extracted.keywords,
    published_at: params.extracted.publishedAt,
    ...(params.extracted.pageCount > 0
      ? { page_count: params.extracted.pageCount }
      : {}),
    canonical_fingerprint: params.extracted.fingerprint || undefined,
    external_id: params.extracted.fingerprint || undefined,
    created_at: now,
    updated_at: now,
    ...(params.libraryLookupFailed
      ? { libraryLookupFailed: true }
      : { unsaved: true }),
  } as PdfContentEntity;
}

function buildLocalPdfFileRequest(
  sourceUrl: string,
): ViewerDocumentResolution<PdfContentEntity, PdfViewerDocument> {
  const requestedLocalFileName = decodePdfSourceFileName(sourceUrl);

  return {
    status: "requires-user-file",
    fileRequest: {
      accept: "application/pdf,.pdf",
      buttonLabel: "Choose PDF File",
      message: requestedLocalFileName
        ? `Choose "${requestedLocalFileName}" to load this local PDF.`
        : "Choose the local PDF file to load it in the viewer.",
    },
  };
}

export function decodePdfSourceFileName(sourceUrl: string): string | undefined {
  const rawFileName = sourceUrl.split("/").pop()?.trim();
  if (!rawFileName) {
    return undefined;
  }

  try {
    return decodeURIComponent(rawFileName);
  } catch {
    return rawFileName;
  }
}

function normalizeComparablePdfTitle(value: string): string {
  return value
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function shouldHydrateLocalPdfEntityTitle(params: {
  entity: PdfContentEntity;
  sourceUrl: string;
}): boolean {
  if (!isLocalFilePdfUrl(params.sourceUrl)) {
    return false;
  }

  const existingTitle = params.entity.title?.trim();
  if (!existingTitle) {
    return true;
  }

  const sourceFileName = decodePdfSourceFileName(params.sourceUrl);
  if (!sourceFileName) {
    return false;
  }

  return (
    normalizeComparablePdfTitle(existingTitle) ===
    normalizeComparablePdfTitle(sourceFileName)
  );
}

function applyPdfEntityTitle(
  entity: PdfContentEntity,
  nextTitle?: string,
): PdfContentEntity {
  const normalizedTitle = nextTitle?.trim();
  if (!normalizedTitle || normalizedTitle === entity.title?.trim()) {
    return entity;
  }

  return {
    ...entity,
    title: normalizedTitle,
  };
}

function getViewerDocumentPageCount(document: PdfViewerDocument): number {
  return document.pageCount;
}

function getViewerDocumentFingerprint(document: PdfViewerDocument): string {
  return document.fingerprint;
}

function readPdfContentFileBytes(params: {
  url: string;
  localFile?: File | null;
  cacheKeys: string[];
  storage: ContentViewerFilesStorageInterface;
  pdfSourceService: PdfViewerServices["pdfSource"];
}): Effect.Effect<Uint8Array, unknown> {
  const { url, localFile, cacheKeys, storage, pdfSourceService } = params;
  const keepBytes = (bytes: Uint8Array) =>
    cachePdfContentFileBytes({
      cacheKeys,
      sourceUrl: url,
      bytes,
      storage,
    }).pipe(Effect.as(bytes));
  const read = Effect.gen(function* () {
    const cachedFile = yield* storage.getFile(cacheKeys);
    if (cachedFile) {
      return cachedFile.bytes;
    }

    if (isLocalFilePdfUrl(url)) {
      if (!localFile) {
        return yield* Effect.fail(new LocalFileRequiredError());
      }

      const buffer = yield* pdfStep(() => localFile.arrayBuffer());
      return yield* keepBytes(new Uint8Array(buffer));
    }

    return yield* keepBytes(yield* pdfSourceService.fetchPdfSource(url));
  });
  // The person chose this file. The cache keeps it, also after they leave, so
  // they do not have to choose it again.
  return localFile && isLocalFilePdfUrl(url)
    ? Effect.uninterruptible(read)
    : read;
}

function cachePdfContentFileBytes(params: {
  cacheKeys: string[];
  sourceUrl: string;
  bytes: Uint8Array;
  storage: ContentViewerFilesStorageInterface;
}): Effect.Effect<void> {
  const now = Date.now();
  const primaryCacheKey = params.cacheKeys[0];
  if (!primaryCacheKey) {
    return Effect.void;
  }

  return params.storage.saveFile({
    cacheKey: primaryCacheKey,
    sourceUrl: params.sourceUrl,
    contentType: PDF_CONTENT_FILE_TYPE,
    bytes: params.bytes,
    byteLength: params.bytes.byteLength,
    createdAt: now,
    lastAccessed: now,
  });
}

function cachePdfContentFileMetadataTitle(params: {
  cacheKeys: string[];
  sourceUrl: string;
  title: string;
  document: PdfViewerDocument;
  storage: ContentViewerFilesStorageInterface;
}): Effect.Effect<void, unknown> {
  const { cacheKeys, sourceUrl, document, storage } = params;
  return Effect.gen(function* () {
    const metadataTitle = params.title.trim();
    const primaryCacheKey = cacheKeys[0];
    if (!metadataTitle || !primaryCacheKey) {
      return;
    }

    const existingFile = yield* storage.getFile(cacheKeys);
    const bytes =
      existingFile?.bytes ?? (yield* pdfStep(() => document.getBytes()));
    const now = Date.now();
    yield* storage.saveFile({
      cacheKey: existingFile?.cacheKey ?? primaryCacheKey,
      sourceUrl: existingFile?.sourceUrl ?? sourceUrl,
      contentType: existingFile?.contentType ?? PDF_CONTENT_FILE_TYPE,
      bytes,
      byteLength: existingFile?.byteLength ?? bytes.byteLength,
      metadataTitle,
      createdAt: existingFile?.createdAt ?? now,
      lastAccessed: now,
    });
  });
}

function getCachedPdfFileMetadataTitle(
  cachedFile: CachedContentViewerFile | null | undefined,
): string | undefined {
  const title = cachedFile?.metadataTitle?.trim();
  return title?.length ? title : undefined;
}

function resolveLocalPdfEntityTitle(params: {
  entity: PdfContentEntity;
  sourceUrl: string;
  document: PdfViewerDocument;
  cacheKeys: string[];
  storage: ContentViewerFilesStorageInterface;
}): Effect.Effect<PdfContentEntity, unknown> {
  const { entity, sourceUrl, document, cacheKeys, storage } = params;
  if (!shouldHydrateLocalPdfEntityTitle(params)) {
    return Effect.succeed(entity);
  }

  return Effect.gen(function* () {
    const cachedFile = yield* storage.getFile(cacheKeys);
    const cachedTitle = getCachedPdfFileMetadataTitle(cachedFile);
    if (cachedTitle) {
      return applyPdfEntityTitle(entity, cachedTitle);
    }

    const extracted = yield* extractPdfMetadataFromViewerDocument(params);
    yield* cachePdfContentFileMetadataTitle({
      cacheKeys,
      sourceUrl,
      title: extracted.title,
      document,
      storage,
    });

    return applyPdfEntityTitle(entity, extracted.title);
  });
}

type PdfViewerDocumentSource = {
  crypto: CryptoServiceInterface;
  url: string;
  localFile?: File | null;
  cacheKeys: string[];
  storage: ContentViewerFilesStorageInterface;
  pdfSourceService: PdfViewerServices["pdfSource"];
};

function createPdfViewerDocument(
  data: Uint8Array,
  fingerprint: string,
): PdfViewerDocument {
  return {
    fingerprint,
    pageCount: 0,
    getBytes: async () => data,
    getMetadata: async () => buildPdfMetadataFromBytes(data),
    destroy: async () => undefined,
  };
}

/** Gives null when the person must choose the local file first. */
function loadPdfViewerDocument(
  params: PdfViewerDocumentSource,
): Effect.Effect<PdfViewerDocument | null, unknown> {
  return readPdfContentFileBytes(params).pipe(
    Effect.flatMap((data) =>
      hashPdfBytesHex(data, params.crypto).pipe(
        Effect.map((fingerprint) =>
          createPdfViewerDocument(data, fingerprint ?? ""),
        ),
      ),
    ),
    Effect.catch((error) =>
      error instanceof LocalFileRequiredError
        ? Effect.succeed(null)
        : Effect.fail(error),
    ),
  );
}

/** Destroys the document when the work fails or stops before it has an owner. */
function withPdfDocument<A>(
  document: PdfViewerDocument,
  work: Effect.Effect<A, unknown>,
): Effect.Effect<A, unknown> {
  return work.pipe(
    Effect.onError(() => Effect.promise(() => document.destroy())),
  );
}

function resolveSavedPdfSourceUrl(
  params: PdfViewerResolveParams,
  contentEntity: PdfContentEntity,
): Effect.Effect<string | null> {
  const contentId = params.contentId ?? contentEntity.id?.trim();
  if (!contentId) {
    return Effect.succeed(null);
  }

  return pdfStep((signal) =>
    params.bgModules.pageInteractions.getPdfViewerSourceUrl(
      {
        contentId,
        publicToken: params.publicToken,
        sharedResourceId: params.sharedResourceId,
      },
      { signal },
    ),
  ).pipe(
    Effect.map(({ sourceUrl }) => sourceUrl?.trim() || null),
    Effect.catch((error) => {
      params.services.reportSourceUrlFailure(error);
      return Effect.succeed(null);
    }),
  );
}

/** Also keeps the title of the metadata with the cached file. */
function extractPdfMetadataFromViewerDocument(params: {
  document: PdfViewerDocument;
  sourceUrl: string;
  cacheKeys: string[];
  storage: ContentViewerFilesStorageInterface;
}): Effect.Effect<ExtractedPdfData> {
  const { document, sourceUrl } = params;
  return Effect.gen(function* () {
    const metadata = yield* pdfStep(() => document.getMetadata());
    const title =
      metadata.info.Title?.trim() ?? metadata.metadata.get("dc:title")?.trim();
    if (title) {
      yield* cachePdfContentFileMetadataTitle({ ...params, title });
    }
    return metadata;
  }).pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.map((metadata) =>
      extractPdfMetadata({
        metadata,
        fingerprint: getViewerDocumentFingerprint(document),
        pageCount: getViewerDocumentPageCount(document),
        sourceUrl,
      }),
    ),
  );
}

type PdfViewerDocumentResolution = ViewerDocumentResolution<
  PdfContentEntity,
  PdfViewerDocument
>;

function resolveSavedPdfDocument(params: {
  request: PdfViewerResolveParams;
  contentEntity: PdfContentEntity;
  storage: ContentViewerFilesStorageInterface;
}): Effect.Effect<PdfViewerDocumentResolution, unknown> {
  const { request, contentEntity, storage } = params;
  return Effect.gen(function* () {
    const originalSourceUrl = contentEntity.url?.trim();
    if (!originalSourceUrl) {
      return yield* Effect.fail(new Error("Saved PDF is missing a source URL"));
    }

    const storageSourceUrl = request.localFile
      ? null
      : yield* resolveSavedPdfSourceUrl(request, contentEntity);
    const sourceUrl = storageSourceUrl ?? originalSourceUrl;
    const cacheKeys = buildPdfContentFileCacheKeys({
      contentId: request.contentId,
      contentEntity,
      sourceUrls: [sourceUrl, originalSourceUrl],
    });

    const document = yield* loadPdfViewerDocument({
      url: sourceUrl,
      localFile: request.localFile,
      cacheKeys,
      storage,
      pdfSourceService: request.services.pdfSource,
      crypto: request.services.crypto,
    });
    if (!document) {
      return buildLocalPdfFileRequest(sourceUrl);
    }

    const entity = yield* withPdfDocument(
      document,
      resolveLocalPdfEntityTitle({
        entity: contentEntity,
        sourceUrl: originalSourceUrl,
        document,
        cacheKeys,
        storage,
      }),
    );
    return {
      status: "resolved",
      resolvedDocument: { entity, sourceUrl, document },
    };
  });
}

/** A publisher can replace a PDF at the same URL. Without a fingerprint,
 * compare the displayed bytes with the account's saved copy. */
function verifyPdfRevision(
  request: PdfViewerResolveParams,
  document: PdfViewerDocument,
  candidate: PdfContentEntity | undefined,
): Effect.Effect<PdfContentEntity | undefined, unknown> {
  if (!candidate || document.fingerprint) return Effect.succeed(candidate);
  return Effect.gen(function* () {
    const signedUrl = yield* resolveSavedPdfSourceUrl(request, candidate);
    if (!signedUrl) {
      return yield* Effect.fail(new Error("Could not verify the saved PDF"));
    }
    const stored = yield* request.services.pdfSource.fetchPdfSource(signedUrl);
    const opened = yield* pdfStep(() => document.getBytes());
    return stored.length === opened.length &&
      stored.every((byte, index) => byte === opened[index])
      ? candidate
      : undefined;
  });
}

export function resolvePdfViewerDocument(
  params: PdfViewerResolveParams,
): Effect.Effect<PdfViewerDocumentResolution, unknown> {
  return Effect.gen(function* () {
    const storage = yield* Effect.try({
      try: () => getContentViewerFilesStorage(params.storage),
      catch: (error) => error,
    });

    if (params.contentEntity?.type === "pdf") {
      return yield* resolveSavedPdfDocument({
        request: params,
        contentEntity: params.contentEntity,
        storage,
      });
    }

    const { contentId } = params;
    if (contentId) {
      const { entity } = yield* pdfStep((signal) =>
        params.bgModules.pageInteractions.getPdfDocumentData(
          {
            contentId,
            publicToken: params.publicToken,
            sharedResourceId: params.sharedResourceId,
          },
          { signal },
        ),
      );

      if (!entity || entity.type !== "pdf") {
        return yield* Effect.fail(new Error("Saved PDF could not be loaded"));
      }
      return yield* resolveSavedPdfDocument({
        request: params,
        contentEntity: entity,
        storage,
      });
    }

    const sourceUrl = params.url?.trim();
    if (!sourceUrl) {
      return yield* Effect.fail(
        new Error("PDF viewer requires either a contentId or a URL"),
      );
    }

    const cacheKeys = buildPdfContentFileCacheKeys({
      sourceUrls: [sourceUrl],
    });
    const document = yield* loadPdfViewerDocument({
      url: sourceUrl,
      localFile: params.localFile,
      cacheKeys,
      storage,
      pdfSourceService: params.services.pdfSource,
      crypto: params.services.crypto,
    });
    if (!document) {
      return buildLocalPdfFileRequest(sourceUrl);
    }

    const saved =
      params.publicToken || params.sharedResourceId || !params.userId
        ? undefined
        : yield* withPdfDocument(
            document,
            params.services
              .findSavedPdfInLibrary({
                fingerprint: getViewerDocumentFingerprint(document),
                sourceUrl,
              })
              .pipe(
                Effect.flatMap((candidate) =>
                  verifyPdfRevision(params, document, candidate),
                ),
                Effect.catch((error) => {
                  params.services.reportLibraryLookupFailure?.(error);
                  return Effect.succeed(null);
                }),
              ),
          );
    if (saved) {
      return {
        status: "resolved",
        resolvedDocument: { entity: saved, sourceUrl, document },
      };
    }

    const entity = yield* withPdfDocument(
      document,
      extractPdfMetadataFromViewerDocument({
        document,
        sourceUrl,
        cacheKeys,
        storage,
      }).pipe(
        Effect.map((extracted) =>
          buildUnsavedPdfEntity({
            sourceUrl,
            extracted,
            libraryLookupFailed: saved === null,
          }),
        ),
      ),
    );
    return {
      status: "resolved",
      resolvedDocument: { entity, sourceUrl, document },
    };
  });
}
