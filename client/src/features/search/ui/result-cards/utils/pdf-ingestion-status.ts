import type { SearchResultEntity } from "../../search-container/logic";

const PDF_STATUS_VALUES = new Set([
  "pending",
  "queued",
  "running",
  "completed",
  "failed",
  "indexing-started",
  "indexing-done",
]);
export type PdfIngestionStatus =
  | "pending"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "indexing-started"
  | "indexing-done";
export const getPdfIngestionStatus = (
  entity: SearchResultEntity,
): PdfIngestionStatus | undefined => {
  if (entity.type !== "pdf") {
    return undefined;
  }
  const status = (
    entity as SearchResultEntity & {
      status?: unknown;
    }
  ).status;
  if (typeof status !== "string") {
    return undefined;
  }
  return PDF_STATUS_VALUES.has(status)
    ? (status as PdfIngestionStatus)
    : undefined;
};
export const isPdfIndexingStatusInProgress = (
  status: PdfIngestionStatus | undefined,
): boolean =>
  status != null &&
  status !== "completed" &&
  status !== "indexing-done" &&
  status !== "failed";

export const getPdfIngestionErrorCode = (
  entity: SearchResultEntity,
): string | undefined => {
  if (entity.type !== "pdf") {
    return undefined;
  }
  const errorCode = (
    entity as SearchResultEntity & {
      ingestion_error_code?: unknown;
    }
  ).ingestion_error_code;
  return typeof errorCode === "string" && errorCode.length > 0
    ? errorCode
    : undefined;
};

export const getPdfIngestionErrorMessage = (
  entity: SearchResultEntity,
): string | undefined => {
  if (entity.type !== "pdf") {
    return undefined;
  }
  const errorMessage = (
    entity as SearchResultEntity & {
      ingestion_error?: unknown;
    }
  ).ingestion_error;
  return typeof errorMessage === "string" && errorMessage.length > 0
    ? errorMessage
    : undefined;
};
