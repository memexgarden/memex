import { createHash } from "node:crypto";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { findSavedPdfInLibrary } from "../utils/pdf-library-lookup";
import { resolveReceiptSavedSource } from "./annotation-save-source";
import {
  seedOwnNote,
  setupSharedReadApp,
} from "./test-fixtures/shared-read-app";
import { newPdf } from "./test-fixtures/test-pdf";

async function setup() {
  const app = await setupSharedReadApp();
  const { note } = await seedOwnNote(app);
  const pageInteractions = app.bgModules.pageInteractions;
  const sourceUrl = `https://example.com/${crypto.randomUUID()}.pdf`;
  async function addPdf(url: string, aliases: string[] = [], saved = true) {
    const fingerprint = createHash("sha256")
      .update(await newPdf())
      .digest("hex");
    const id = mapPdfContentIdDeterministicSync({ fingerprint });
    await app.sql.query(
      "insert into public.content_entities(id,type,external_id,metadata) values ($1,'pdf',$2,$3)",
      [
        id,
        fingerprint,
        JSON.stringify({
          url,
          source_urls: aliases,
          canonical_fingerprint: fingerprint,
        }),
      ],
    );
    if (saved) {
      await app.sql.query(
        "insert into public.user_content_entities(user_id,content_id) values ($1,$2)",
        [app.firstUser.id, id],
      );
      await app.sql.query(
        "insert into public.content_entities_relationships(source_id,target_id) values ($1,$2)",
        [note, id],
      );
    }
    return { id, fingerprint };
  }
  const resolve = (fingerprint?: string) => {
    const tempId = crypto.randomUUID();
    return Effect.runPromise(
      resolveReceiptSavedSource({
        pageInteractions,
        sourceContentUnsavedReference: {
          clientReferenceId: tempId,
          entity: {
            id: tempId,
            type: "pdf",
            url: sourceUrl,
            external_id: fingerprint,
          },
        },
        noteId: note,
      }),
    );
  };
  return { addPdf, resolve, sourceUrl, pageInteractions };
}

it.each(["first", "last"])(
  "matches the source when a note references it %s alongside another PDF",
  async (order) => {
    const { addPdf, resolve, sourceUrl } = await setup();
    const other = "https://example.com/other.pdf";
    if (order === "last") await addPdf(other);
    const source = await addPdf(sourceUrl);
    if (order === "first") await addPdf(other);
    expect((await resolve())?.id).toBe(source.id);
  },
);

it("keeps the right revision when two PDFs have the same source URL", async () => {
  const { addPdf, resolve, sourceUrl } = await setup();
  const first = await addPdf(sourceUrl);
  const second = await addPdf(sourceUrl);
  expect((await resolve(first.fingerprint))?.id).toBe(first.id);
  expect((await resolve(second.fingerprint))?.id).toBe(second.id);
  expect(await resolve()).toBeUndefined();
});

it("identifies the source through a mirror URL and ignores an unrelated PDF", async () => {
  const { addPdf, resolve, sourceUrl } = await setup();
  await addPdf("https://example.com/other.pdf");
  expect(await resolve()).toBeUndefined();
  const mirror = await addPdf("https://example.com/mirror.pdf", [sourceUrl]);
  expect((await resolve())?.id).toBe(mirror.id);
});

it("finds the library alias when a different PDF outside the library has the primary URL", async () => {
  const { addPdf, pageInteractions, sourceUrl } = await setup();
  await addPdf(sourceUrl, [], false);
  const mirror = await addPdf("https://example.com/mirror.pdf", [sourceUrl]);
  const saved = await Effect.runPromise(
    findSavedPdfInLibrary(pageInteractions, { fingerprint: "", sourceUrl }),
  );
  expect(saved?.id).toBe(mirror.id);
});
