// @vitest-environment happy-dom
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay/context";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";
import { act } from "@testing-library/react";
import { createPortal } from "react-dom";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { createContextValue } from "@/features/core/live/ui/context-provider";
import { MemexReferenceEmbedModeContext } from "./contexts";
import { MemexStaticContent } from "./static-content";
import { Editor } from "@tiptap/react";
import { describe, expect, it, onTestFinished } from "vitest";
import { video, videoMoment } from "./test-youtube-references";
import type {
  PageEntity,
  TagEntity,
} from "@app/common/features/page-interactions/types";
import webPage from "@/features/testing/fixtures/content-types/web.json";
import { MemexEditorLogic } from "./memex-editor-logic";
import {
  EDITOR_ID,
  settle,
  paragraph,
  doc,
  outline,
  setupEditor,
} from "./test-editor-logic";

const TAG: TagEntity = {
  // A tag of the landing demo library (public sample data).
  id: "22222222-2222-4222-8222-222222222203",
  name: "health",
  created_at: 0,
  updated_at: 0,
};

/** The saved page of the captured web fixture; Wikipedia serves this title. */
const page: PageEntity = {
  id: "0d6a3f0e-6a0c-4d2b-9a59-5f0b0c5a8a11",
  type: "web",
  url: webPage.url,
  normalized_url: "en.wikipedia.org/wiki/Memex",
  title: "Memex",
  created_at: 0,
  updated_at: 0,
};

/** happy-dom has no DragEvent with a data transfer. */
function createDropEvent(dataTransfer: DataTransfer): DragEvent {
  const event = new DragEvent("drop", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    dataTransfer: { value: dataTransfer },
    clientX: { value: 0 },
    clientY: { value: 0 },
  });
  return event;
}

function paste(editor: Editor, text: string, html?: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  if (html) clipboardData.setData("text/html", html);
  const event = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("MemexEditorLogic references", () => {
  it("keeps a range inside its sentence when editing a single-note card", async () => {
    const selector = videoMoment(20);
    const { logic, mount } = setupEditor({
      prepare: (global) => global.addContentEntitiesToCache([selector]),
      inputs: {
        preserveVideoBlocks: true,
        content: doc({
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            { type: "memex-reference", attrs: { contentId: selector.id } },
            { type: "text", text: " here" },
          ],
        }),
      },
    });
    const editor = await mount();
    editor.commands.insertContentAt(1, "Edit: ");
    expect(outline(logic.getEditorRef().getEditorJSONState())).toEqual([
      "paragraph:Edit: See |moment| here",
    ]);
  });

  it.each(["block", "inline"])(
    "keeps the player on a single-note card with a saved %s range",
    async (format) => {
      const selector = videoMoment(20);
      const { globalLogic, services, bgModules, wrapper } = setupEditor({
        prepare: (global) => global.addContentEntitiesToCache([selector]),
      });
      const runtime = createContextValue({
        globalLogic,
        services,
        bgModules,
        events: globalLogic.events,
        uiCapabilities: createAppUICapabilities(),
      });
      const ref = {
        type: "memex-reference",
        attrs: { contentId: selector.id },
      };
      const text = paragraph(video.title!);
      const content =
        format === "block"
          ? doc(ref, text)
          : doc({
              ...text,
              content: [{ type: "text", text: "See " }, ref, ...text.content!],
            });
      // Keep the frame detached so the test never contacts YouTube.
      wrapper.remove();
      let view!: ReturnType<typeof renderInApp>;
      await act(async () => {
        view = renderInApp(
          createPortal(
            <OverlayEnvironmentProvider anchor={wrapper}>
              <ThemeProvider theme="light">
                <MemexReferenceEmbedModeContext.Provider value="inline-youtube">
                  <MemexStaticContent
                    runtime={runtime}
                    content={content}
                    editorId={EDITOR_ID}
                    context="notes"
                  />
                </MemexReferenceEmbedModeContext.Provider>
              </ThemeProvider>
            </OverlayEnvironmentProvider>,
            wrapper,
          ),
        );
      });
      onTestFinished(() => view.unmount());
      const player = wrapper.querySelector("iframe");
      expect(player?.src).toContain(
        `/embed/${video.external_id}?start=${selector.start_time}`,
      );
      const sentence = wrapper.querySelector("p");
      expect(sentence?.textContent).toContain(video.title);
      if (format === "inline") {
        expect(sentence?.textContent).toMatch(/^See /);
        expect(
          sentence?.querySelectorAll('[role="button"][aria-label^="Jump to"]'),
        ).toHaveLength(2);
      }
    },
  );

  it.each([undefined, 20])(
    "keeps a video time ending at %s inline with note text",
    async (end) => {
      const selector = videoMoment(end);
      const { logic, mount } = setupEditor({
        inputs: {
          currentContentEntityId: video.id,
          content: doc(paragraph("See")),
        },
        prepare: (global) =>
          global.addContentEntitiesToCache([video, selector]),
      });
      const editor = await mount();
      editor.commands.setTextSelection(4);
      await logic.getEditorRef().addMention({ contentId: selector.id });
      expect(outline(editor.getJSON())).toEqual(["paragraph:See |moment| "]);
    },
  );

  it("adds a picked page to a note as a chip, and the page of the note as a block", async () => {
    const { inputs, logic, mount } = setupEditor({
      inputs: { content: doc(paragraph("See @jo")) },
      prepare: (global) => global.addContentEntitiesToCache([page]),
    });
    const editor = await mount();

    logic.handleMentionSelect({
      entity: page,
      rangeToDelete: { from: 5, to: 8 },
    });
    await settle();
    expect(outline(editor.getJSON())).toEqual([`paragraph:See |${page.id}| `]);
    expect(
      editor.$doc.querySelector("memex-inline-reference")?.attributes,
    ).toMatchObject({
      contentId: page.id,
      title: "Memex",
      referenceType: "page",
      renderType: "small",
    });

    logic.receiveInputs({ ...inputs, currentContentEntityId: page.id });
    logic.setContent(doc(paragraph("See")));
    editor.commands.setTextSelection(4);
    logic.handleMentionSelect({ entity: page });
    await settle();
    expect(outline(editor.getJSON())).toEqual([
      "paragraph:See",
      `memex-block-reference:${page.id}`,
      "paragraph:",
    ]);
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
  });

  it("adds a mention at the selection, in the empty line or at the end", async () => {
    const { inputs, logic, mount } = setupEditor({
      inputs: { context: undefined, type: "user" },
    });
    const editor = await mount();
    const ref = logic.getEditorRef();

    await ref.addMention({ contentId: video.id });
    expect(outline(ref.getEditorJSONState())).toMatchInlineSnapshot(`
      [
        "memex-reference:fcdff55f-ef24-5898-bda1-4df88a005236",
        "paragraph:",
      ]
    `);

    logic.setContent(doc(paragraph("Text"), paragraph("End")));
    editor.commands.setTextSelection(5);
    await ref.addMention({ contentId: video.id });
    expect(outline(ref.getEditorJSONState())).toMatchInlineSnapshot(`
      [
        "paragraph:Text",
        "memex-reference:fcdff55f-ef24-5898-bda1-4df88a005236",
        "paragraph:",
        "paragraph:End",
      ]
    `);

    logic.receiveInputs({ ...inputs, editable: false });
    logic.refreshEditorFromInputs();
    logic.setContent(doc(paragraph("Text")));
    editor.commands.setTextSelection(1);
    await ref.addMention(
      { contentId: video.id },
      { appendIfNotEditable: true },
    );
    expect(outline(ref.getEditorJSONState())).toMatchInlineSnapshot(`
      [
        "paragraph:Text",
        "memex-reference:fcdff55f-ef24-5898-bda1-4df88a005236",
        "paragraph:",
      ]
    `);
    expect(editor.isEditable).toBe(false);
  });

  it("adds a tag of the current page, and only its name in a search", async () => {
    const note = setupEditor();
    await note.mount();
    // Without a current page there is nothing to link the tag to.
    await note.logic.insertTagReference({ tag: TAG, editorRole: "user" });
    expect(note.logic.isEmpty()).toBe(true);

    const search = setupEditor({
      inputs: {
        context: undefined,
        editorState: "search",
        content: doc(paragraph("a #he")),
      },
    });
    const searchEditor = await search.mount();
    searchEditor.commands.focus();
    searchEditor.commands.setTextSelection(6);
    await search.logic.handleTagPickerSelect(TAG);
    expect(searchEditor.getText()).toBe("a #health ");
  });

  it("reports and shows a reference that cannot be inserted", async () => {
    const { errors, inputs, logic, mount, seenEvents } = setupEditor();
    await mount();
    const failure = new Error("The content cache is closed");
    const fail = () => {
      throw failure;
    };
    logic.receiveInputs({
      ...inputs,
      contentEntityResolver: {
        getContentEntitiesById: fail,
        getReferencesByContentEntityId: fail,
        getReferencesForContentEntityId: fail,
        resolveContentEntityByAnyId: fail,
      },
    });

    await logic.insertReferenceContent({ contentId: video.id }, "user");
    expect(errors).toEqual([
      {
        type: "captureError",
        error: failure,
        options: {
          context: "Memex editor reference insertion failed",
          errorClass: "red",
        },
      },
    ]);
    expect(seenEvents.at(-1)).toEqual({
      type: "showError",
      errorCategory: "red",
      message: "Could not insert the reference. Please try again.",
    });
    expect(logic.isEmpty()).toBe(true);
  });
});

describe("MemexEditorLogic paste and drop", () => {
  it("pastes chat text as lines and copied references as chips", async () => {
    const { logic, mount } = setupEditor({ inputs: { context: "agent-chat" } });
    const editor = await mount();

    expect(paste(editor, "one\r\ntwo")).toBe(true);
    expect(outline(logic.getEditorJSONState())).toEqual([
      "paragraph:one",
      "paragraph:two",
    ]);
    expect(paste(editor, "")).toBe(false);

    const source = setupEditor({
      inputs: {
        editorId: "source",
        content: doc(paragraph("Look at"), {
          type: "memex-reference",
          attrs: { contentId: video.id },
        }),
      },
    });
    const sourceEditor = await source.mount();
    const copied = sourceEditor.view.serializeForClipboard(
      sourceEditor.state.doc.slice(0, sourceEditor.state.doc.content.size),
    );
    logic.clearContent();
    expect(paste(editor, copied.text, copied.dom.innerHTML)).toBe(true);
    expect(outline(logic.getEditorJSONState())).toMatchInlineSnapshot(`
      [
        "paragraph:Look at",
        "paragraph:fcdff55f-ef24-5898-bda1-4df88a005236",
        "paragraph:",
      ]
    `);
    expect(
      editor.$doc.querySelector("memex-inline-reference")?.attributes,
    ).toMatchObject({ contentId: video.id, title: video.title });
  });

  it("pastes one line in a search and plain text in a code block", async () => {
    const search = setupEditor({ inputs: { editorState: "search" } });
    const searchEditor = await search.mount();
    expect(paste(searchEditor, "one\n\ntwo")).toBe(true);
    expect(searchEditor.getText()).toBe("one two");

    const note = setupEditor({
      inputs: {
        content: doc({
          type: "codeBlock",
          content: [{ type: "text", text: "a" }],
        }),
      },
    });
    const noteEditor = await note.mount();
    noteEditor.commands.setTextSelection(2);
    expect(paste(noteEditor, "\nb")).toBe(true);
    expect(outline(note.logic.getEditorJSONState())[0]).toBe("codeBlock:a\nb");
  });

  it.each(["text/plain", "text/uri-list"])(
    "leaves a web link dropped as %s to the editor",
    async (format) => {
      const { logic, mount } = setupEditor({
        inputs: { context: "agent-chat", content: doc(paragraph("Look at")) },
      });
      await mount();
      const { handleDrop } = logic.getEditorOptions().editorProps;
      const data = new DataTransfer();
      data.setData(format, webPage.url);
      const event = createDropEvent(data);
      expect(handleDrop({ posAtCoords: () => ({ pos: 8 }) }, event)).toBe(
        false,
      );
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it("drops a Memex reference at the pointer, and refuses an unusable image", async () => {
    const { logic, mount, seenEvents } = setupEditor({
      inputs: { context: "agent-chat", content: doc(paragraph("Look at")) },
    });
    const editor = await mount();
    const { handleDrop } = logic.getEditorOptions().editorProps;
    const view = { posAtCoords: () => ({ pos: 8 }) };

    const referenceData = new DataTransfer();
    referenceData.setData(
      "application/x-memex-reference",
      JSON.stringify({ contentId: video.id }),
    );
    const referenceDrop = createDropEvent(referenceData);
    expect(handleDrop(view, referenceDrop)).toBe(true);
    expect(referenceDrop.defaultPrevented).toBe(true);
    await settle();
    expect(outline(editor.getJSON())).toEqual([
      `paragraph:Look at |${video.id}| `,
    ]);

    const imageData = new DataTransfer();
    imageData.items.add(new File([], "empty.png", { type: "image/png" }));
    const imageDrop = createDropEvent(imageData);
    expect(handleDrop(view, imageDrop)).toBe(true);
    expect(seenEvents.at(-1)).toMatchObject({
      type: "showError",
      message: "Drag & Drop does not work for this image. Copy & Paste instead",
    });

    const imageLink = new DataTransfer();
    imageLink.setData(
      "text/uri-list",
      `https://i.ytimg.com/vi/${video.external_id}/hqdefault.jpg`,
    );
    const imageLinkDrop = createDropEvent(imageLink);
    expect(handleDrop(view, imageLinkDrop)).toBe(true);
    expect(imageLinkDrop.defaultPrevented).toBe(true);

    const textDrop = createDropEvent(new DataTransfer());
    expect(handleDrop(view, textDrop)).toBe(false);
    expect(textDrop.defaultPrevented).toBe(false);
  });
});
