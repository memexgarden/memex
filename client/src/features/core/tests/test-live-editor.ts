import { Editor } from "@tiptap/react";
import { expect, onTestFinished, vi } from "vitest";
import type {
  BaseGlobalUILogicType,
  ExtUIContextType,
} from "@/features/core/live/ui/types";
import type { MemexEditorLogicProps } from "@/features/editor/types";
import { MemexEditorLogic } from "@/features/editor/ui/memex-editor-logic";

// The shared app runs in Node and gives only its window and document.
const EDITOR_GLOBALS = [
  "getComputedStyle",
  "ShadowRoot",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

/** Mounts the real editor of a chat message, which registers itself in the app. */
export async function openChatEditor(
  app: Pick<ExtUIContextType, "bgModules"> & {
    globalLogic: BaseGlobalUILogicType;
    uiServices: ExtUIContextType["services"];
  },
  inputs: Pick<MemexEditorLogicProps, "editorId" | "currentContentEntityId">,
) {
  const { globalLogic, uiServices, bgModules } = app;
  for (const name of EDITOR_GLOBALS) vi.stubGlobal(name, window[name]);
  const logic = new MemexEditorLogic({
    services: uiServices,
    globalLogic,
    bgModules,
    storage: undefined as never,
    initialInputs: {
      events: globalLogic.events,
      commandActions: globalLogic,
      editable: true,
      context: "agent-chat",
      onConfirm: () => {},
      onCancel: () => {},
      ...inputs,
    },
  });
  const wrapper = document.createElement("div");
  document.body.append(wrapper);
  await logic.initialize();
  logic.setEditorWrapper(wrapper);
  const editor = new Editor({ ...logic.getEditorOptions(), element: wrapper });
  onTestFinished(async () => {
    await logic.cleanup();
    editor.destroy();
  });
  await expect.poll(() => logic.state.isEditorReady).toBe(true);
  return { editor, logic };
}
