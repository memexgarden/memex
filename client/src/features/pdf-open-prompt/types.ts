import type { Effect } from "effect";

/** A page asks the background to open its PDF in the Memex reader. */
export const OPEN_PDF_MESSAGE = "MEMEX_OPEN_PDF";

export interface OpenPdfMessage {
  type: typeof OPEN_PDF_MESSAGE;
  url: string;
}

export type OpenPdfResponse =
  { status: "success" } | { status: "error"; message: string };

export interface PdfReaderServiceInterface {
  /** Shows the PDF in this tab, or the sign-in page in a new tab. */
  open(url: string): Effect.Effect<void, unknown>;
}
