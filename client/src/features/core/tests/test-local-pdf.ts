import { buildTestEntitlements } from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { newPdf } from "@/features/global-ui-state/ui/test-fixtures/test-pdf";
import {
  createResolvedDocument,
  PDF_ID,
} from "@/features/content-viewer/utils/test-fixtures/embedpdf-fakes";
import { setCurrentPdfUnsavedReferenceForViewer } from "@/features/content-viewer/ui/page-document-helpers";

/** The real app with its server and a PDF from the disk that is open and not saved. */
export async function openLocalPdf(lookupFailed = false) {
  const app = await setupSharedReadApp({
    entitlements: buildTestEntitlements(),
  });
  const { bgModules, globalLogic } = app;
  const server = watchCloudCalls(app);
  const { calls, saved, storedFiles } = server;
  const bytes = await newPdf();

  const web = createResolvedDocument();
  const url = "file:///papers/paper.pdf";
  const entity = {
    ...web.entity,
    url,
    ...(lookupFailed ? { libraryLookupFailed: true } : { unsaved: true }),
  };
  const resolvedDocument = {
    ...web,
    entity,
    sourceUrl: url,
    document: { ...web.document, getBytes: async () => bytes },
  };
  globalLogic.addContentEntitiesToCache([entity]);
  globalLogic.setCurrentContentEntity(PDF_ID);
  setCurrentPdfUnsavedReferenceForViewer({
    globalLogic,
    pageInteractions: bgModules.pageInteractions,
    resolvedDocument,
  });
  return {
    ...app,
    server,
    resolvedDocument,
    requests: calls,
    /** The library of the reader, as the database has it. */
    library: () => saved(app.first.user.id),
    libraryOfOtherAccount: () => saved(app.second.user.id),
    /** The server has the bytes of the PDF from the disk for this content. */
    hasPdfFile: async (contentId: string) =>
      (await storedFiles(contentId)).some(({ bytes: stored }) =>
        Buffer.from(stored, "base64").equals(bytes),
      ),
  };
}
