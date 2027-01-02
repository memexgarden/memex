import type { PdfDocumentPage } from "@app/common/features/page-interactions/types";
import { normalizePdfPublishedAt } from "@app/common/features/core/utils/content/normalize-pdf-published-at";
import { extractPdfXmpMetadataFromBytes } from "@/features/core/utils/pdf-xmp";

export type PdfMetadataResult = {
  info: Record<string, string | undefined>;
  metadata: {
    get(key: string): string | undefined;
  };
};

export type ExtractedPdfData = {
  title: string;
  authors?: string[];
  keywords?: string;
  publishedAt?: number;
  pageCount: number;
  fingerprint: string;
  pages: PdfDocumentPage[];
  metadata: Record<string, unknown>;
};

function normalizePdfAuthorList(author?: string): string[] {
  const normalizedAuthor = author?.trim();
  if (!normalizedAuthor) {
    return [];
  }

  return normalizedAuthor
    .split(/\s*(?:,|;|\band\b)\s*/i)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function buildPdfMetadataFromBytes(
  bytes: Uint8Array,
): PdfMetadataResult {
  const xmpMetadata = extractPdfXmpMetadataFromBytes(bytes);
  const info = xmpMetadata?.pdfFileMetadata ?? {};

  return {
    info,
    metadata: {
      get: (key: string) => {
        if (key === "dc:title") {
          return info.Title;
        }
        return undefined;
      },
    },
  };
}

export function extractPdfMetadata(params: {
  metadata: PdfMetadataResult | null;
  fingerprint: string;
  pageCount: number;
  sourceUrl: string;
}): ExtractedPdfData {
  const { metadata, fingerprint, pageCount, sourceUrl } = params;
  const pdfInfo = metadata?.info;

  return {
    title:
      pdfInfo?.Title ||
      metadata?.metadata?.get?.("dc:title") ||
      sourceUrl.split("/").pop() ||
      "Untitled PDF",
    authors: normalizePdfAuthorList(pdfInfo?.Author),
    keywords: pdfInfo?.Keywords,
    publishedAt: normalizePdfPublishedAt(pdfInfo?.CreationDate),
    pageCount,
    fingerprint,
    pages: [],
    metadata: {
      pdf_file_metadata: pdfInfo ?? {},
    },
  };
}
