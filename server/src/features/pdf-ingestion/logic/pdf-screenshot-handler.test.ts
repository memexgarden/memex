import { randomUUID } from "node:crypto";
import * as mupdf from "mupdf";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { openObjectStorage } from "../../core/live/object-storage";
import { createTestBackend } from "../../core/tests/api";

// The test type check cannot read the `.ts` import paths of server/functions.
const { default: handler } = (await import(
  `../../../../functions/pdf-screenshot-mupdf/${"index"}.ts`
)) as { default: (request: Request) => Promise<Response> };

/** A page of one inch, or of two inches. */
function createPdf(points: number): string {
  const document = new mupdf.PDFDocument();
  document.insertPage(
    -1,
    document.addPage([0, 0, points, points], 0, document.newDictionary(), ""),
  );
  return Buffer.from(document.saveToBuffer("").asUint8Array()).toString(
    "base64",
  );
}

it("stores a readable picture of the pages of each request of a worker", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  process.env.BACKGROUND_WORKER_SERVICE_TOKEN = "worker-token";
  const { objectStorage } = openObjectStorage({
    publicOrigin: backend.stack.baseUrl,
    serviceKey: backend.stack.serviceRoleKey,
    fetch,
  });

  const widths: number[] = [];
  for (const points of [72, 144]) {
    const storagePrefix = `test-${randomUUID()}`;
    const path = `${storagePrefix}/page-0001.png`;
    onTestFinished(async () => {
      await objectStorage.remove({ bucket: "images", paths: [path] });
    });
    const response = await handler(
      new Request(`${backend.stack.functionsUrl}/pdf-screenshot-mupdf`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-background-worker-token": "worker-token",
        },
        body: JSON.stringify({
          pdfBase64: createPdf(points),
          storagePrefix,
          dpi: 72,
        }),
      }),
    );
    expect(await response.json()).toMatchObject({
      bucket: "images",
      pagesProcessed: 1,
      uploads: [{ storagePath: path }],
    });

    const { data, error } = await objectStorage.download({
      bucket: "images",
      path,
    });
    if (error) throw error;
    expect(data.type).toBe("image/png");
    widths.push(
      new mupdf.Image(new Uint8Array(await data.arrayBuffer())).getWidth(),
    );
  }
  // Each request stored the picture of its own page.
  expect(widths).toEqual([72, 144]);
}, 60_000);
