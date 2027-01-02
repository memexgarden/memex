// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import { getNotesListResultCardOverrides } from "./notes-list-result-card-overrides";
import { setupNotesListViewLogicTest } from "./test-notes-list-view-logic";

const noteEntity: AnnotationEntity = {
  id: "note-1",
  type: "annotation",
  user_id: "user-1",
  content: {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Server B" }] },
    ],
  },
  text: "Server B",
  tag_ids: [],
  created_at: 1,
  updated_at: 300,
};

const preservedDraft = {
  userId: "user-1",
  savedAt: 1,
  text: "Local revert A",
  content: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Local revert A" }],
      },
    ],
  },
};

describe("preserved local draft recovery in notes list", () => {
  it("toggles, copies, reports clipboard errors, and resets preserved draft state on account switch", async () => {
    const copyText = vi.fn(async () => {});
    const { logic, capturedErrors, initialInputs } =
      await setupNotesListViewLogicTest({
        inputs: { currentUserId: "user-1" },
        clipboard: { copyText } as never,
      });

    logic.togglePreservedLocalNoteDraft("note-1");
    expect(logic.state.expandedPreservedDraftNoteIds).toEqual({
      "note-1": true,
    });

    await logic.copyPreservedLocalNoteDraft("note-1", "Local revert A");
    expect(copyText).toHaveBeenCalledWith("Local revert A");
    expect(logic.state.copiedPreservedDraftNoteIds).toEqual({ "note-1": true });
    expect(logic.state.preservedDraftCopyErrorByNoteId).toEqual({});

    logic.receiveInputs({ ...initialInputs, currentUserId: "user-2" });
    expect(logic.state.expandedPreservedDraftNoteIds).toEqual({});
    expect(logic.state.copiedPreservedDraftNoteIds).toEqual({});
    expect(logic.state.preservedDraftCopyErrorByNoteId).toEqual({});

    const clipboardError = new Error("Clipboard denied");
    copyText.mockRejectedValueOnce(clipboardError);
    await logic.copyPreservedLocalNoteDraft("note-1", "Local revert A");
    expect(capturedErrors).toContainEqual(
      expect.objectContaining({
        type: "captureError",
        error: clipboardError,
        options: expect.objectContaining({
          context: "notes-list:copy-preserved-local-draft",
        }),
      }),
    );
    expect(logic.state.preservedDraftCopyErrorByNoteId["note-1"]).toBeTruthy();
  });

  it("renders aligned view/copy controls without Retry only for the owning user on text conflict", async () => {
    const { logic: viewLogic } = await setupNotesListViewLogicTest({
      inputs: { currentUserId: "user-1" },
      clipboard: { copyText: vi.fn(async () => {}) } as never,
    });
    const baseParams = {
      entity: noteEntity,
      props: {},
      state: {
        succeededUnsavedNoteRetryIds: {},
        unsavedNotesRetryState: "pristine" as const,
      } as never,
      logic: { retryUnsavedNotes: vi.fn(), deleteNote: vi.fn() } as never,
      canEditSelectedSource: true,
      shouldShowNoteAuthors: false,
      publicUserProfilesById: {},
      requestProfile: async () => null,
      preservedLocalNoteDraftsById: { "note-1": preservedDraft },
      viewLogic,
    };

    const wrongUserOverrides = getNotesListResultCardOverrides({
      ...baseParams,
      currentUserId: "user-2",
      viewState: viewLogic.state,
    });
    expect(wrongUserOverrides?.footerHeader).toBeUndefined();

    const identicalTextOverrides = getNotesListResultCardOverrides({
      ...baseParams,
      entity: {
        ...noteEntity,
        content: preservedDraft.content,
        text: preservedDraft.text,
      },
      currentUserId: "user-1",
      viewState: viewLogic.state,
    });
    expect(identicalTextOverrides?.footerHeader).toBeUndefined();

    const nonTextConflictOverrides = getNotesListResultCardOverrides({
      ...baseParams,
      entity: {
        ...noteEntity,
        content: preservedDraft.content,
        text: preservedDraft.text,
      },
      preservedLocalNoteDraftsById: {
        "note-1": { ...preservedDraft, hasNonTextConflict: true },
      },
      currentUserId: "user-1",
      viewState: viewLogic.state,
    });
    expect(nonTextConflictOverrides?.footerHeader).toBeDefined();

    const collapsedOverrides = getNotesListResultCardOverrides({
      ...baseParams,
      currentUserId: "user-1",
      viewState: viewLogic.state,
    });
    const collapsedHtml = renderToStaticMarkup(
      <>{collapsedOverrides?.footerHeader}</>,
    );
    expect(collapsedHtml).toContain("View local copy");
    expect(collapsedHtml).toContain("Copy text");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain("aria-label=");
    expect(collapsedHtml).not.toContain("Copy local copy");
    expect(collapsedHtml).not.toContain("Retry");
    expect(collapsedHtml).not.toContain("Local revert A");

    viewLogic.togglePreservedLocalNoteDraft("note-1");
    await viewLogic.copyPreservedLocalNoteDraft("note-1", preservedDraft.text);
    const expandedOverrides = getNotesListResultCardOverrides({
      ...baseParams,
      currentUserId: "user-1",
      viewState: viewLogic.state,
    });
    const expandedHtml = renderToStaticMarkup(
      <>{expandedOverrides?.footerHeader}</>,
    );
    expect(expandedHtml).toContain("Hide local copy");
    expect(expandedHtml).toContain("Copied");
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("Local revert A");
    expect(expandedHtml).not.toContain("Retry");
  });
});
