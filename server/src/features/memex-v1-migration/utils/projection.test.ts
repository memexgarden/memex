import { afterEach, expect, it, vi } from "vitest";
import { MEMEX_V1_FIREBASE_PROJECT_ID } from "./contracts";
import { projectMemexV1Snapshot } from "./projection";
import { MemexV1FirestoreSource } from "./source";
import { TestMigrationBackend } from "./test-migration-backend";
import {
  addLibraryDocuments,
  PDF_CONTENT_ID,
  TEST_USER_ID,
  VIDEO_CONTENT_ID,
  WEB_CONTENT_ID,
} from "./test-migration-worker";

afterEach(() => vi.unstubAllGlobals());

async function project(backend: TestMigrationBackend) {
  const source = new MemexV1FirestoreSource({
    projectId: MEMEX_V1_FIREBASE_PROJECT_ID,
    getAccessToken: async () => "access",
    fetchImpl: backend.fetch,
  });
  return projectMemexV1Snapshot({
    snapshot: await source.readSnapshot("legacy"),
    destinationUserId: TEST_USER_ID,
  });
}

it("projects a V1 library and counts what it cannot resolve", async () => {
  const backend = new TestMigrationBackend();
  addLibraryDocuments(backend);
  const projection = await project(backend);

  expect(
    projection.content.map((item) => [item.sourceId, item.contentId, item.url]),
  ).toEqual([
    ["web", WEB_CONTENT_ID, "https://memex.garden/"],
    ["video", VIDEO_CONTENT_ID, "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["web-again", WEB_CONTENT_ID, "https://memex.garden/"],
    ["pdf", PDF_CONTENT_ID, "file:///paper.pdf"],
  ]);
  expect(projection.content.at(-1)?.pdfSourceUploadId).toBe("upload-1");
  expect(projection.skipped).toEqual({
    content_without_usable_locator: 1,
    tag_without_name: 1,
    tag_connection_without_tag: 1,
    tag_connection_without_content: 1,
    list_entry_without_resolved_target: 1,
    annotation_without_resolved_parent: 1,
    annotation_without_semantic_content: 1,
    annotation_tag_without_annotation: 1,
    annotation_list_entry_without_resolved_target: 1,
  });

  const [highlight, screenshot] = projection.annotations;
  expect(highlight).toMatchObject({
    text: "Note",
    selector: {
      metadata: {
        quote: "Highlight",
        prefix: "before",
        suffix: "after",
        start: 1,
        end: 10,
        position: { strategy: "hyp-anchoring" },
      },
    },
    content: {
      content: [
        {
          type: "memex-reference",
          attrs: { contentId: highlight.selector?.id },
        },
        { type: "paragraph", content: [{ type: "text", text: "Note" }] },
      ],
    },
  });
  expect(screenshot.images).toMatchObject([
    { sourceId: "imagePng", startTime: 42 },
  ]);
  expect(JSON.stringify(screenshot.content)).toContain(
    `"contentId":"${screenshot.images?.[0].selectorId}"`,
  );
});

it("prefers the remote address of a PDF over its V1 upload", async () => {
  const backend = new TestMigrationBackend();
  backend.addDocument("personalContentMetadata", "paper", {
    canonicalUrl: "https://memex.cloud/ct/paper.pdf",
  });
  const pdf = {
    personalContentMetadata: "paper",
    format: "pdf",
    fingerprint: "b".repeat(32),
  };
  backend.addDocument("personalContentLocator", "upload", {
    ...pdf,
    location: "upload-2",
    locationScheme: "upload-storage-v1",
  });
  expect((await project(backend)).content).toMatchObject([
    { url: "file:///memex-v1/paper.pdf", pdfSourceUploadId: "upload-2" },
  ]);

  backend.addDocument("personalContentLocator", "remote", {
    ...pdf,
    location: "https://arxiv.org/pdf/1706.03762",
    locationType: "remote",
  });
  expect((await project(backend)).content).toMatchObject([
    { url: "https://arxiv.org/pdf/1706.03762", pdfSourceUploadId: null },
  ]);
});

it("keeps the quote and the image of a highlight whose body is only an image", async () => {
  const backend = new TestMigrationBackend();
  addLibraryDocuments(backend);
  backend.addDocument("personalAnnotation", "image-highlight", {
    personalContentMetadata: "web",
    body: '<p><img src="imagePng"></p>',
  });
  backend.addDocument("personalAnnotationSelector", "image-selector", {
    personalAnnotation: "image-highlight",
    selector: JSON.stringify({
      descriptor: {
        strategy: "hyp-anchoring",
        content: [{ type: "TextQuoteSelector", exact: "Highlight" }],
      },
    }),
  });

  const highlight = (await project(backend)).annotations.find(
    ({ sourceId }) => sourceId === "image-highlight",
  );

  const selector = JSON.stringify(highlight?.selector?.metadata);
  expect(highlight?.images).toHaveLength(1);
  expect(selector).toContain('"type":"text","text":"Highlight"');
  expect(selector).toContain(`"contentId":"${highlight?.images?.[0].id}"`);
});

it("gives an old channel address the identity of the address that is saved", async () => {
  const backend = new TestMigrationBackend();
  for (const [id, url] of [
    ["old", "https://www.youtube.com/user/NASA"],
    ["new", "https://www.youtube.com/@NASA"],
  ])
    backend.addDocument("personalContentMetadata", id, { canonicalUrl: url });

  const [old, current] = (await project(backend)).content;

  expect(old.url).toBe("https://www.youtube.com/user/NASA");
  expect([old.externalId, old.contentId]).toEqual([
    current.externalId,
    current.contentId,
  ]);
});
