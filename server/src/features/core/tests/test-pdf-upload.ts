import { createHash, randomUUID } from "node:crypto";
import { runBoundaryEffect } from "../utils/boundary-effect";
import { PdfIngestionLogic } from "../../pdf-ingestion/logic/pdf-ingestion-logic";
import { PdfNativeDocumentService } from "../../pdf-ingestion/services/pdf-native-document-service";
import { PdfIngestionStorage } from "../../pdf-ingestion/storage/pdf-ingestion-storage";
import { TestPdfIngestionStorage } from "../../pdf-ingestion/storage/test-pdf-ingestion-storage";
import type { PdfIngestionInitializeInput } from "../../pdf-ingestion/types";
import {
  createLogRecorder,
  createTestPdfIngestionDeps,
  paperBytes,
} from "../../pdf-ingestion/utils/test-pdf-ingestion-deps";

/** An uploaded PDF, with the real start of its ingestion. */
export async function uploadTestPdf({
  userId,
  startIngestion,
  ...storageDeps
}: ConstructorParameters<typeof PdfIngestionStorage>[0] & {
  userId: string;
  startIngestion: (jobId: string) => void;
}) {
  const logger = createLogRecorder();
  const storage = new PdfIngestionStorage(storageDeps);
  const { deps } = createTestPdfIngestionDeps({
    storage: new TestPdfIngestionStorage(),
    logger,
    nativeDocuments: new PdfNativeDocumentService({ logger }),
  });
  deps.storage = { pdfIngestion: storage };
  const logic = new PdfIngestionLogic(deps);
  // Bytes after the end of the file give each test its own PDF.
  const bytes = new Uint8Array([
    ...paperBytes,
    ...new TextEncoder().encode(`\n% ${randomUUID()}\n`),
  ]);
  const sourceStorage = {
    bucket: "pdf-assets" as const,
    storagePath: `pending/${userId}/${randomUUID()}/paper.pdf`,
  };
  await storage.uploadObject({
    bucket: sourceStorage.bucket,
    path: sourceStorage.storagePath,
    bytes,
    contentType: "application/pdf",
    ownerUserId: userId,
  });
  return {
    fingerprint: createHash("sha256").update(bytes).digest("hex"),
    sourceStorage,
    initialize: (payload: PdfIngestionInitializeInput) =>
      runBoundaryEffect(logic.initializePdfSource({ payload, startIngestion })),
  };
}
