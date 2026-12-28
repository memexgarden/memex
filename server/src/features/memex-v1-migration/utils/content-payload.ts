import type { FunctionHandlerDeps } from "../../core/handlers/types";
import type { MemexV1FirestoreSource } from "./source";
import { Effect } from "effect";
import { attempt, attemptWrite } from "../../core/utils/attempt";
import type { PdfContentEntity } from "@app/common/features/page-interactions/types";
import {
  MEMEX_V1_FIREBASE_PROJECT_ID,
  type MemexV1ProjectedContent,
} from "./contracts";
import { normalizeMemexV1ContentUrlForSave } from "./normalize-content-url-for-save";
import type {
  SaveContentInput,
  SaveContentItemInput,
  SaveContentUrlInput,
} from "@app/common/features/page-interactions/handlers/types";

export function contentPayloadForItem(
  item: MemexV1ProjectedContent,
  html?: string,
): SaveContentItemInput {
  const migrationSource = {
    project_id: MEMEX_V1_FIREBASE_PROJECT_ID,
    collection: "personalContentMetadata",
    source_id: item.sourceId,
    source_created_at: item.sourceCreatedAt,
    source_updated_at: item.sourceUpdatedAt,
    source_content_type: item.sourceContentType,
    content_type: item.contentType,
    external_id: item.externalId,
    content_id: item.contentId,
    library_id: item.libraryId,
  };
  if (item.pdfSourceUploadId) {
    const data: Partial<PdfContentEntity> & {
      migration_source: typeof migrationSource;
    } = {
      id: item.contentId,
      type: "pdf",
      external_id: item.externalId,
      canonical_fingerprint: item.externalId,
      url: item.url,
      title: item.title ?? "Untitled PDF",
      abstract: item.description ?? undefined,
      image_url: item.imageUrl ?? undefined,
      source_urls: [item.url],
      created_at: Date.parse(item.sourceCreatedAt),
      updated_at: Date.parse(item.sourceUpdatedAt),
      migration_source: migrationSource,
    };
    return {
      data,
      skipBilling: true,
      waitForFetch: true,
      waitForEnrichment: false,
      waitForIndexing: false,
    } satisfies SaveContentInput;
  }
  return {
    data: {
      ...(html ? { html } : {}),
      url: normalizeMemexV1ContentUrlForSave(item.url),
      title: item.title ?? undefined,
      description: item.description ?? undefined,
      image_url: item.imageUrl ?? undefined,
      created_at: Date.parse(item.sourceCreatedAt),
      updated_at: Date.parse(item.sourceUpdatedAt),
      migration_source: migrationSource,
    },
    provider: item.contentType === "twitter" ? "rapidapi" : undefined,
    skipBilling: true,
    waitForFetch: true,
    waitForEnrichment: false,
    waitForIndexing: false,
  } satisfies SaveContentUrlInput;
}

function isWebSnapshot(item: MemexV1ProjectedContent): boolean {
  return (
    item.contentType === "web" &&
    item.sourceContentType === "web" &&
    !item.pdfSourceUploadId
  );
}

/** The save of a page, with the copy or PDF file that V1 keeps of it. */
export function prepareContentPayloadForItem({
  item,
  legacyFirebaseUid,
  userId,
  source,
  deps,
}: {
  item: MemexV1ProjectedContent;
  legacyFirebaseUid: string;
  userId: string;
  source: Pick<MemexV1FirestoreSource, "readStoredPdf" | "readStoredWebHtml">;
  deps: Pick<FunctionHandlerDeps, "pageInteractionsRuntimeWorkflow">;
}): Effect.Effect<SaveContentItemInput, unknown> {
  return Effect.gen(function* () {
    if (isWebSnapshot(item)) {
      const html = yield* attempt(() =>
        source.readStoredWebHtml(legacyFirebaseUid, item.sourceId),
      );
      return contentPayloadForItem(item, html ?? undefined);
    }
    const payload = contentPayloadForItem(item);
    const uploadId = item.pdfSourceUploadId;
    if (!uploadId) return payload;
    const bytes = yield* attempt(() =>
      source.readStoredPdf(legacyFirebaseUid, uploadId),
    );
    const pdfSourceStorage = yield* attemptWrite(() =>
      deps.pageInteractionsRuntimeWorkflow.uploadInlinePdfSourceForInitialization(
        {
          userId,
          pdfSource: {
            pdfBase64: Buffer.from(bytes).toString("base64"),
            sourceFileName: item.contentId + ".pdf",
          },
        },
      ),
    );
    return { ...payload, pdfSourceStorage };
  });
}
