import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  answerOutside,
  runOnTestServer,
  setupSharedReadApp,
  takenTestServer,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  newPdf,
  publishPdf,
} from "@/features/global-ui-state/ui/test-fixtures/test-pdf";
import { shouldShowSidebarSavePageAction } from "@/features/in-page-ui/ui/sidebar/sidebar-display-state";
import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { PdfSourceService } from "../services/pdf-source-service";
import { openTestContentViewerFilesStorage } from "../storage/open-test-content-viewer-files-storage";
import { ContentViewerPageLogic } from "./content-viewer-page-logic";
import { createTestContentViewerInputs } from "./test-content-viewer-page";

runOnTestServer();

async function openWebPdfInViewer(options?: {
  bytes?: Uint8Array;
  url?: string;
  failLibraryLookup?: boolean;
}) {
  const app = await setupSharedReadApp();
  const bytes = options?.bytes ?? (await newPdf());
  const url = options?.url ?? (await publishPdf(crypto.randomUUID(), bytes));
  const server = takenTestServer();
  app.answerOnServer("get-pdf-viewer-source");
  const files = await openTestContentViewerFilesStorage();
  const page = createTestContentViewerInputs({ url });
  const { context } = page.initialInputs;
  Object.assign(context, {
    events: app.globalLogic.events,
    globalLogic: app.globalLogic,
    bgModules: app.bgModules,
    storage: { contentViewerFiles: files.storage },
  });
  Object.assign(context.services, {
    runtimeConfig: createAppRuntimeConfig(),
    crypto: new CryptoService(globalThis.crypto),
    pdfSource: new PdfSourceService({
      fetch: server.fetch,
      functionsUrl: `${server.origin}/api/v1/functions`,
      apiUrl: server.origin,
    }),
  });
  if (options?.failLibraryLookup) {
    app.failRequests("get_content_entities");
  }
  const logic = new ContentViewerPageLogic({
    initialInputs: page.initialInputs,
  });
  onTestFinished(() => logic.cleanup());
  return {
    ...app,
    ...page,
    bytes,
    url,
    logic,
    whenLoaded: () =>
      vi.waitFor(() => expect(logic.state.loadState).not.toBe("running")),
  };
}

it("keeps the self-hosted PDF proxy restricted to public sources", async () => {
  const server = takenTestServer();
  const endpoint = new URL("/api/v1/functions/fetch-pdf-proxy", server.origin);
  endpoint.searchParams.set("url", "http://localhost/private.pdf");
  const response = await server.fetch(endpoint);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: "Blocked PDF source URL",
  });
});

it.each([false, true])(
  "opens a saved web PDF from the library (legacy save flags: %s)",
  async (legacyFlags) => {
    const bytes = await newPdf();
    const url = await publishPdf(crypto.randomUUID(), bytes);
    const viewer = await openWebPdfInViewer({ bytes, url });
    const stored = await viewer.bgModules.pageInteractions.saveContentEntity({
      data: { url },
    });

    if (legacyFlags) {
      await takenTestServer().sql.query(
        `UPDATE content_entities SET metadata = metadata || '{"unsaved":true,"localSaveFailed":true}'::jsonb WHERE id = $1`,
        [stored.id],
      );
    }

    await viewer.logic.initialize();
    await viewer.whenLoaded();

    expect(viewer.logic.state.loadState).toBe("success");
    const entity = viewer.logic.state.resolution?.resolvedDocument.entity;
    if (stored.type !== "pdf") throw new Error("Expected a saved PDF");
    expect(entity).toMatchObject({ id: stored.id, title: stored.title });
    expect(entity).not.toHaveProperty("localSaveFailed", true);
    expect(entity).not.toHaveProperty("unsaved", true);
    expect(viewer.calls.routes).toEqual([`tab=1&contentId=${stored.id} true`]);
  },
  30_000,
);

it("reopens an older library PDF by content ID without stale save flags", async () => {
  const viewer = await openWebPdfInViewer();
  const stored = await viewer.bgModules.pageInteractions.saveContentEntity({
    data: { url: viewer.url },
  });
  await takenTestServer().sql.query(
    `UPDATE content_entities SET metadata = metadata || '{"unsaved":true,"localSaveFailed":true}'::jsonb WHERE id = $1`,
    [stored.id],
  );
  viewer.answerOnServer("get-content-entities");
  const reopened = new ContentViewerPageLogic({
    initialInputs: {
      ...viewer.initialInputs,
      url: null,
      contentId: stored.id,
      searchParams: new URLSearchParams({ contentId: stored.id, tab: "1" }),
    },
  });
  onTestFinished(() => reopened.cleanup());
  await reopened.initialize();
  await vi.waitFor(() => expect(reopened.state.loadState).toBe("success"));
  const entity = reopened.state.resolution?.resolvedDocument.entity;
  expect(entity).toMatchObject({ type: "pdf", id: stored.id });
  expect(entity).not.toHaveProperty("unsaved", true);
  expect(entity).not.toHaveProperty("localSaveFailed", true);
}, 30_000);

it("opens an unsaved web PDF with its canonical SHA-256 fingerprint and creates no library entry", async () => {
  const bytes = await newPdf();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const canonicalId = mapPdfContentIdDeterministicSync({ fingerprint: sha256 });
  const viewer = await openWebPdfInViewer({ bytes });
  const { saved } = watchCloudCalls(viewer);

  await viewer.logic.initialize();
  await viewer.whenLoaded();

  expect(viewer.logic.state.loadState).toBe("success");
  expect(viewer.logic.state.resolution?.resolvedDocument.entity).toMatchObject({
    id: canonicalId,
    type: "pdf",
    url: viewer.url,
    canonical_fingerprint: sha256,
    external_id: sha256,
    unsaved: true,
  });
  expect(await saved(viewer.firstUser.id)).toEqual([]);
  expect(viewer.calls.routes).toEqual([]);
}, 30_000);

it("keeps a web PDF readable without claiming it is unsaved when the library lookup fails", async () => {
  const viewer = await openWebPdfInViewer({ failLibraryLookup: true });
  const errors: string[] = [];
  viewer.globalLogic.events.listen((event) => {
    if (event.type === "showError") errors.push(event.message);
  });

  await viewer.logic.initialize();
  await viewer.whenLoaded();

  expect(viewer.logic.state.loadState).toBe("success");
  const entity = viewer.logic.state.resolution?.resolvedDocument.entity as
    | ({
        unsaved?: boolean;
        libraryLookupFailed?: boolean;
        type: "pdf";
      } & Record<string, unknown>)
    | undefined;
  expect(entity?.unsaved).not.toBe(true);
  expect(entity?.libraryLookupFailed).toBe(true);
  expect(
    shouldShowSidebarSavePageAction({
      isContentViewerRoute: true,
      contentType: entity?.type,
      libraryLookupFailed: entity?.libraryLookupFailed,
    }),
  ).toBe(false);
  expect(viewer.calls.routes).toEqual([]);
  expect(
    viewer.capturedErrors.map((event) =>
      event.type === "captureError" ? event.options?.context : undefined,
    ),
  ).toEqual(["content-viewer:pdf-library-lookup"]);
  expect(errors).toEqual(["Could not load saved page status."]);
}, 30_000);

it("skips fingerprint lookup without crypto.subtle and lets the server replace the ID on save", async () => {
  const originalCrypto = globalThis.crypto;
  vi.stubGlobal("crypto", {
    randomUUID: originalCrypto.randomUUID.bind(originalCrypto),
    getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
  });
  const viewer = await openWebPdfInViewer();
  const { saved } = watchCloudCalls(viewer);
  viewer.paths.length = 0;

  await viewer.logic.initialize();
  await viewer.whenLoaded();

  expect(viewer.logic.state.loadState).toBe("success");
  expect(viewer.paths).not.toContain("get_content_entities");
  const unsavedEntity = viewer.logic.state.resolution?.resolvedDocument.entity;
  expect(unsavedEntity).toMatchObject({ type: "pdf", unsaved: true });
  expect(unsavedEntity?.external_id).toBeUndefined();

  await viewer.globalLogic.saveCurrentPage();

  const [stored] = await saved(viewer.firstUser.id);
  expect(stored?.type).toBe("pdf");
  expect(stored?.id).not.toBe(unsavedEntity?.id);
  expect(viewer.globalLogic.state.currentContentEntity).toBe(stored?.id);
}, 30_000);

it.each(["same", "different"])(
  "checks a URL match against the %s revision without crypto.subtle",
  async (revision) => {
    const storedBytes = await newPdf();
    const bytes = revision === "same" ? storedBytes : await newPdf();
    const url = await publishPdf(crypto.randomUUID(), storedBytes);
    const viewer = await openWebPdfInViewer({ bytes, url });
    const stored = await viewer.bgModules.pageInteractions.saveContentEntity({
      data: { url },
    });
    await answerOutside({
      address: url,
      body: bytes,
      contentType: "application/pdf",
    });
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", {
      randomUUID: originalCrypto.randomUUID.bind(originalCrypto),
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
    });
    viewer.initialInputs.context.services.crypto = new CryptoService(
      globalThis.crypto,
    );

    await viewer.logic.initialize();
    await viewer.whenLoaded();

    expect(viewer.logic.state.loadState).toBe("success");
    const entity = viewer.logic.state.resolution?.resolvedDocument.entity;
    if (revision === "different") {
      expect(entity?.id).not.toBe(stored.id);
      expect(entity).toMatchObject({ type: "pdf", unsaved: true });
      expect(viewer.calls.routes).toEqual([]);
      return;
    }
    expect(entity).toMatchObject({ id: stored.id, type: "pdf" });
    expect(entity).not.toHaveProperty("unsaved", true);
    expect(viewer.calls.routes).toEqual([`tab=1&contentId=${stored.id} true`]);
  },
  30_000,
);

it("updates the viewer document and route when the first note on an unsaved PDF saves via a processing receipt", async () => {
  const bytes = await newPdf();
  const url = "file:///papers/receipt-note-paper.pdf";
  const viewer = await openWebPdfInViewer({ bytes, url });
  const { saved, storedFiles } = watchCloudCalls(viewer);
  const savedRoutes: string[] = [];
  const page = createTestContentViewerInputs({
    url,
    onSavedContentEntityId: (id) => void savedRoutes.push(id),
  });
  Object.assign(page.initialInputs.context, {
    events: viewer.globalLogic.events,
    globalLogic: viewer.globalLogic,
    bgModules: viewer.bgModules,
    storage: viewer.initialInputs.context.storage,
  });
  Object.assign(page.initialInputs.context.services, {
    runtimeConfig: viewer.initialInputs.context.services.runtimeConfig,
    pdfSource: viewer.initialInputs.context.services.pdfSource,
    crypto: viewer.initialInputs.context.services.crypto,
  });
  const viewerLogic = new ContentViewerPageLogic({
    initialInputs: page.initialInputs,
  });
  onTestFinished(() => viewerLogic.cleanup());
  await viewerLogic.initialize();
  await vi.waitFor(() => expect(viewerLogic.state.fileRequest).not.toBeNull());
  const localFile = Object.assign(
    new File([new Uint8Array(bytes)], "receipt-note-paper.pdf", {
      type: "application/pdf",
    }),
    { arrayBuffer: async () => new Uint8Array(bytes).buffer },
  );
  viewerLogic.setSelectedLocalFile(localFile);
  await vi.waitFor(() => expect(viewerLogic.state.loadState).toBe("success"));
  const unsavedPdfId = viewerLogic.state.resolution!.resolvedDocument.entity.id;

  const noteId = crypto.randomUUID();
  await viewer.globalLogic.saveNoteToPage(
    {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "First note" }] },
      ],
    },
    unsavedPdfId,
    noteId,
  );

  await vi.waitFor(
    async () => {
      const stored = await saved(viewer.firstUser.id);
      expect(stored.some((item) => item.type === "pdf")).toBe(true);
      expect(stored.some((item) => item.id === noteId)).toBe(true);
    },
    { timeout: 15_000 },
  );
  const pdf = (await saved(viewer.firstUser.id)).find(
    (item) => item.type === "pdf",
  )!;
  expect(
    (await storedFiles(pdf.id)).some(({ bytes: stored }) =>
      Buffer.from(stored, "base64").equals(bytes),
    ),
  ).toBe(true);
  await vi.waitFor(() => {
    expect(viewerLogic.state.resolution?.resolvedDocument.entity).toMatchObject(
      { id: pdf.id, unsaved: false },
    );
    expect(savedRoutes).toEqual([pdf.id]);
  });
  expect(viewer.globalLogic.state.currentContentEntity).toBe(pdf.id);
}, 30_000);
