import { readFile } from "node:fs/promises";
import type { Effect } from "effect";
import {
  createFunctionHandler,
  type WrapperOptions,
} from "../_shared/wrapper.ts";
import { backendLogger } from "~/features/core/live/backend-logger.ts";
import { createObjectStorageService } from "~/features/core/live/object-storage.ts";
import { backgroundWorkerServiceAuth } from "~/features/core/utils/background-worker-service-auth.ts";
import {
  buildStoragePrefix,
  normalizeDpi,
  normalizeMaxPages,
  normalizePageNumbers,
  normalizePdfPath,
  PdfScreenshotLogic,
  resolvePdfSourceWithService,
} from "./logic.ts";
import { MupdfService, PdfSourceService } from "./services.ts";
import { PdfScreenshotStorage } from "./storage.ts";
import type { PdfScreenshotInput, PdfScreenshotOutput } from "./types.ts";

export {
  buildStoragePrefix,
  normalizeDpi,
  normalizeMaxPages,
  normalizePageNumbers,
  normalizePdfPath,
};

const options: WrapperOptions = {
  serviceAuth: backgroundWorkerServiceAuth,
};

const pdfSource = new PdfSourceService((path) => readFile(path));

export function resolvePdfSource(
  input: Pick<PdfScreenshotInput, "pdfPath" | "pdfBase64">,
): Promise<{ source: string; bytes: Uint8Array }> {
  return resolvePdfSourceWithService(input, pdfSource);
}

let screenshots: PdfScreenshotLogic | undefined;

/**
 * The process reads the storage settings once. It does so on the first request,
 * so that a missing setting fails a request and not the start of the runtime.
 */
function getScreenshots(): PdfScreenshotLogic {
  return (screenshots ??= new PdfScreenshotLogic(
    new PdfScreenshotStorage(
      createObjectStorageService({ logger: backendLogger, fetch }),
    ),
    pdfSource,
    new MupdfService(),
  ));
}

function screenshotPdf(
  input: PdfScreenshotInput,
): Effect.Effect<PdfScreenshotOutput, unknown> {
  return getScreenshots().execute(input);
}

const handler = createFunctionHandler(options, screenshotPdf);

export default handler;
