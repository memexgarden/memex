import { describe, expect, it } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { normalizeServerContentReferences } from "@/features/core/utils/content-entity-cache";
import { normalizeContentEntityForClient } from "@/features/page-interactions/utils/normalize-content-entity";
import {
  buildAnnotationEntity,
  buildPageEntity,
} from "../ui/test-fixtures/global-ui-harness";
import { ServerAnnotationSnapshots } from "./server-annotation-snapshots";

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("ServerAnnotationSnapshots", () => {
  it("invalidates a prior snapshot when a linked annotation response omits its per-note relationship row or contentEntityIds", () => {
    const snapshots = new ServerAnnotationSnapshots();
    const page = { ...buildPageEntity("page-1"), unsaved: false };
    const note = buildAnnotationEntity("note-1", "Linked note", {
      content: doc("Linked note"),
      user_id: "user-1",
      tag_ids: [],
      updated_at: 100,
    });

    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: {
        contentEntities: [page, note],
        tagEntities: [],
        referencesByContentEntityId: {
          "page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
          "note-1": {
            contentEntityIds: [{ id: "page-1" }, { id: "selector-1" }],
            tagIds: [],
          },
        },
      },
    });
    expect(snapshots.get("user-1", "note-1")?.outgoingReferenceIds).toEqual([
      "page-1",
      "selector-1",
    ]);

    // Partial linked annotation: newer revision returned without its own
    // referencesByContentEntityId row must invalidate instead of defaulting to [].
    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: {
        contentEntities: [page, { ...note, updated_at: 200 }],
        tagEntities: [],
        referencesByContentEntityId: {
          "page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
        },
      },
    });
    expect(snapshots.get("user-1", "note-1")).toBeUndefined();

    // Seed again, then deliver a row whose contentEntityIds array is missing.
    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: {
        contentEntities: [page, note],
        tagEntities: [],
        referencesByContentEntityId: {
          "note-1": { contentEntityIds: [{ id: "page-1" }], tagIds: [] },
        },
      },
    });
    expect(snapshots.get("user-1", "note-1")).toBeDefined();

    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: {
        contentEntities: [page, { ...note, updated_at: 300 }],
        tagEntities: [],
        referencesByContentEntityId: {
          "note-1": { tagIds: [] } as never,
        },
      },
    });
    expect(snapshots.get("user-1", "note-1")).toBeUndefined();
  });

  it("records a snapshot when the server explicitly returns complete empty outgoing links", () => {
    const snapshots = new ServerAnnotationSnapshots();
    const note = buildAnnotationEntity("note-solo", "Solo note", {
      content: doc("Solo note"),
      user_id: "user-1",
      tag_ids: [],
      updated_at: 200,
    });

    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: {
        contentEntities: [note],
        tagEntities: [],
        referencesByContentEntityId: {
          "note-solo": { contentEntityIds: [], tagIds: [] },
        },
      },
    });

    expect(snapshots.get("user-1", "note-solo")).toMatchObject({
      annotation: { id: "note-solo", updated_at: 200 },
      outgoingReferenceIds: [],
    });
  });

  it("keeps the page reference when a legacy stored page payload carries metadata unsaved true", () => {
    const snapshots = new ServerAnnotationSnapshots();
    const note = buildAnnotationEntity("note-1", "Upgraded note", {
      content: {
        type: "doc",
        content: [
          { type: "memex-reference", attrs: { contentId: "page-1" } },
          {
            type: "paragraph",
            content: [{ type: "text", text: "Upgraded note" }],
          },
        ],
      },
      user_id: "user-1",
      tag_ids: [],
      updated_at: 200,
    });
    const normalizedReferences = normalizeServerContentReferences({
      contentEntities: [
        {
          ...buildPageEntity("page-1"),
          unsaved: true,
          localSaveFailed: true,
        } as never,
        note,
      ],
      tagEntities: [],
      referencesByContentEntityId: {
        "page-1": { contentEntityIds: [{ id: "note-1" }], tagIds: [] },
        "note-1": { contentEntityIds: [{ id: "page-1" }], tagIds: [] },
      },
    });
    expect(normalizedReferences.contentEntities[0]).not.toHaveProperty(
      "unsaved",
    );
    expect(normalizedReferences.contentEntities[0]).not.toHaveProperty(
      "localSaveFailed",
    );

    snapshots.recordFromOwnReferences({
      ownerId: "user-1",
      references: normalizedReferences,
    });

    expect(snapshots.get("user-1", "note-1")?.outgoingReferenceIds).toEqual([
      "page-1",
    ]);
  });

  it("preserves search library membership unsaved flags in client entity normalization", () => {
    const sharedViewPage = normalizeContentEntityForClient({
      ...buildPageEntity("page-shared"),
      unsaved: true,
    });
    expect(sharedViewPage.unsaved).toBe(true);
  });
});
