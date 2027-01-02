// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import type { JSONContent } from "@tiptap/core";
import {
  AnnotationContentLogic,
  type AnnotationContentLogicDependencies,
} from "./annotation-content-logic";

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function openNote(inputs: { editable: boolean }) {
  const owners = new Set<object>();
  const initialInputs: AnnotationContentLogicDependencies = {
    content: doc("stored"),
    editorLifecycleKey: "note",
    contentReadinessKey: "note",
    shouldWaitForReferencedContent: false,
    hasInlineReferences: false,
    ...inputs,
  };
  const logic = new AnnotationContentLogic({
    setUnsavedInput: (owner, hasUnsavedInput) => {
      if (hasUnsavedInput) owners.add(owner);
      else owners.delete(owner);
    },
    initialInputs,
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  return {
    logic,
    hasUnsavedInput: () => owners.size > 0,
    update: (updates: Partial<AnnotationContentLogicDependencies>) =>
      logic.receiveInputs({ ...initialInputs, ...updates }),
  };
}

it("reports text that differs from the stored note", async () => {
  const { logic, hasUnsavedInput } = await openNote({ editable: true });
  logic.handleContentChanged(doc("stored"));
  expect(hasUnsavedInput()).toBe(false);
  logic.handleContentChanged(doc("changed"));
  expect(hasUnsavedInput()).toBe(true);
  logic.handleContentChanged(doc("stored"));
  expect(hasUnsavedInput()).toBe(false);
});

it("takes the report back when a save or a cancel ends the edit", async () => {
  const { logic, hasUnsavedInput, update } = await openNote({ editable: true });
  logic.handleContentChanged(doc("changed"));
  update({ editable: false, content: doc("changed") });
  expect(hasUnsavedInput()).toBe(false);
  logic.handleContentChanged(doc("late"));
  expect(hasUnsavedInput()).toBe(false);
});

it("takes the report back when the card closes", async () => {
  const { logic, hasUnsavedInput } = await openNote({ editable: true });
  logic.handleContentChanged(doc("changed"));
  await logic.cleanup();
  expect(hasUnsavedInput()).toBe(false);
});
