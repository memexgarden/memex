// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import { video } from "./test-youtube-references";
import { EDITOR_ID, outline, settle, setupEditor } from "./test-editor-logic";

it("keeps the text that a person types before the queued reference runs", async () => {
  const { globalLogic, logic, mount, wrapper } = setupEditor({
    prepare: (global) =>
      global.enqueuePendingEditorCommand(EDITOR_ID, {
        target: "notes",
        operations: [
          {
            type: "insertReference",
            contentEntityId: video.id,
            contentEntity: video,
          },
          { type: "focus" },
        ],
      }),
  });
  const unsubscribe = logic.subscribe(() => {
    const { editor } = logic;
    if (!editor || !wrapper.querySelector("p")) return;
    unsubscribe();
    editor.commands.insertContentAt(
      editor.state.doc.content.size - 1,
      "Typed at once",
    );
  });

  await mount();
  await settle(300);

  expect(globalLogic.hasPendingEditorCommands(EDITOR_ID)).toBe(false);
  expect(logic.editor?.getText()).toContain("Typed at once");
  expect(outline(logic.getEditorJSONState()).join()).toContain(video.id);
  expect(globalLogic.state.contentEntities[video.id]).toBeDefined();
});

it("takes the focus once, and not again after the person used the page", async () => {
  const { logic, mount } = setupEditor({ inputs: { focusWhenReady: true } });
  const link = document.createElement("button");
  document.body.append(link);
  onTestFinished(() => link.remove());
  const focused: boolean[] = [];
  const unsubscribe = logic.subscribe(() => {
    if (!logic.state.isEditorReady) return;
    unsubscribe();
    queueMicrotask(() => {
      focused.push(logic.editor?.view.hasFocus() === true);
      link.focus();
    });
  });

  await mount();
  await settle(100);

  expect(focused).toEqual([true]);
  expect(document.activeElement).toBe(link);
});
