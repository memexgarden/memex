// @vitest-environment happy-dom
import { Editor } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { expect, it, onTestFinished } from "vitest";
import { RetainedEditorDocumentLogic } from "./retained-editor-document-logic";
import { setupEditor } from "./test-editor-logic";

it("lets an editor shrink that stayed alive while its view was hidden", async () => {
  const logic = new RetainedEditorDocumentLogic({
    globalLogic: setupEditor().globalLogic,
    initialInputs: { editorId: "note" },
  });
  const wrapper = document.createElement("div");
  wrapper.style.height = "96px";
  document.body.append(wrapper);
  const editor = new Editor({
    extensions: [StarterKit],
    onBeforeCreate: logic.handleBeforeCreate,
  });
  onTestFinished(() => {
    editor.destroy();
    wrapper.remove();
  });
  logic.setWrapper(wrapper);
  await expect.poll(() => editor.isInitialized).toBe(true);

  // Tiptap keeps its editor when the view shows again at once.
  logic.setWrapper(null);
  expect(wrapper.style.minHeight).toBe("96px");
  logic.setWrapper(wrapper);

  expect(wrapper.style.minHeight).toBe("");
});
