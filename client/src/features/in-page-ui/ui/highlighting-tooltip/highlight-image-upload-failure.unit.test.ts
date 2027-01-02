import { Effect } from "effect";
import { expect, it } from "vitest";
import type { TextSelectorEntity } from "@app/common/features/page-interactions/types";
import { ONE_PIXEL_PNG } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import { setupTooltipApp } from "./test-tooltip-app";

const FAILURE = "Could not save an image in the highlight.";

/** A highlight with an image that waits in a new note, not saved yet. */
async function setup() {
  const app = await setupTooltipApp();
  app.uiServices.contentExtraction.fetchImage = () =>
    Effect.succeed({
      bytesBase64: ONE_PIXEL_PNG.bytes,
      mimeType: ONE_PIXEL_PNG.mimeType,
    });
  const uploads = app.server.holdEach("upload-image");
  const paragraph = document.createElement("p");
  paragraph.innerHTML =
    'Image <img src="https://example.com/picture.png" alt="Chart">';
  document.body.appendChild(paragraph);
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  await app.tooltip.createHighlight({ range, openEditor: true });
  const upload = await uploads.next();
  const selector = () =>
    Object.values(app.globalLogic.state.contentEntities).find(
      (entity) => entity.type === "selector",
    ) as TextSelectorEntity;
  const saveNote = async () => {
    const { id, target_id } = selector();
    await app.globalLogic.saveNoteToPage(
      {
        type: "doc",
        content: [{ type: "memex-reference", attrs: { contentId: id } }],
      },
      target_id,
      crypto.randomUUID(),
      false,
    );
    const saved = await app.server.saved(app.firstUser.id);
    return JSON.stringify(
      saved.find(({ type }) => type === "selector")?.metadata,
    );
  };
  return { ...app, upload, saveNote };
}

it("saves the highlight without the ID of an image that did not upload", async () => {
  const { errors, saveNote, upload } = await setup();

  upload.fail(new Error("Upload refused"));
  await expect.poll(() => errors).toContain(FAILURE);
  const stored = await saveNote();

  expect(stored).toContain("https://example.com/picture.png");
  expect(stored).not.toMatch(/"contentId":"/);
});

it("keeps the ID of an image that uploaded", async () => {
  const { errors, firstUser, saveNote, server, upload } = await setup();

  upload.release();
  await expect
    .poll(async () => (await server.storedFiles(firstUser.id)).length)
    .toBe(1);
  const stored = await saveNote();

  expect(stored).toMatch(/"contentId":"/);
  expect(errors).toEqual([]);
});
