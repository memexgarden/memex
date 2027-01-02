import { describe, expect, it } from "vitest";
import { DEFAULT_NOTES_EDITOR_ID } from "@/features/notes-list/types";
import { AgentChatEditorTarget } from "@/features/global-ui-state/ui/agent-chat-editor-target";
import { DEFAULT_AGENT_CHAT_EDITOR_ID } from "@/features/core/ui/components/shared-composer/types";
import type { EditorCommandRequest } from "./editor-command-types";
import { resolveDashboardEditorCommandEditorId } from "./dashboard-editor-lookup";

/** An editor lookup that knows only the mounted editor ids. */
function editorLookup(params: {
  mountedEditorIds: string[];
  activeEditorId?: string;
  lastActiveEditorId?: string;
  openChatEditorId?: string;
}) {
  const mounted = new Set(params.mountedEditorIds);
  const agentChatEditor = new AgentChatEditorTarget();
  const { openChatEditorId } = params;
  if (openChatEditorId)
    agentChatEditor.setOpenChat({ findEditorId: () => openChatEditorId });
  return {
    state: {
      activeEditorId: params.activeEditorId,
      lastActiveEditorId: params.lastActiveEditorId,
    },
    getEditor: (editorId: string) =>
      mounted.has(editorId) ? { editorId } : undefined,
    agentChatEditor,
  };
}

function request(
  fields: Pick<EditorCommandRequest, "target"> & Partial<EditorCommandRequest>,
): EditorCommandRequest {
  return { operations: [], ...fields };
}

describe("resolveDashboardEditorCommandEditorId", () => {
  it("uses the explicit editor id of the request for every target", () => {
    const lookup = editorLookup({
      mountedEditorIds: ["notes-list-a"],
      lastActiveEditorId: "notes-list-a",
    });

    expect(
      resolveDashboardEditorCommandEditorId(
        lookup,
        request({
          target: "notes",
          routing: "last-active-editor",
          editorId: "notes-list-b",
        }),
      ),
    ).toBe("notes-list-b");
    expect(
      resolveDashboardEditorCommandEditorId(
        lookup,
        request({ target: "editor", editorId: "reader-editor" }),
      ),
    ).toBe("reader-editor");
  });

  it("routes an editor command to the last active mounted editor, else the active one", () => {
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["agent-chat-2", "notes-list-a"],
          lastActiveEditorId: "agent-chat-2",
          activeEditorId: "notes-list-a",
        }),
        request({ target: "editor", routing: "last-active-editor" }),
      ),
    ).toBe("agent-chat-2");
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["notes-list-a"],
          lastActiveEditorId: "agent-chat-2",
          activeEditorId: "notes-list-a",
        }),
        request({ target: "editor", routing: "last-active-editor" }),
      ),
    ).toBe("notes-list-a");
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: [],
          lastActiveEditorId: "agent-chat-2",
          activeEditorId: "notes-list-a",
        }),
        request({ target: "editor", routing: "last-active-editor" }),
      ),
    ).toBeNull();
  });

  it("finds no editor for an editor command without routing", () => {
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["notes-list-a"],
          activeEditorId: "notes-list-a",
        }),
        request({ target: "editor" }),
      ),
    ).toBeNull();
  });

  it("routes an agent chat command to the editor of the open chat, a new draft to the default one", () => {
    const lookup = editorLookup({
      mountedEditorIds: ["agent-chat-1", "agent-chat-3", "notes-list-a"],
      lastActiveEditorId: "agent-chat-1",
      activeEditorId: "notes-list-a",
      openChatEditorId: "agent-chat-3",
    });
    const editorIdFor = (routing: EditorCommandRequest["routing"]) =>
      resolveDashboardEditorCommandEditorId(
        lookup,
        request({ target: "agent-chat", routing }),
      );

    expect(editorIdFor("last-active-editor")).toBe("agent-chat-3");
    expect(editorIdFor(undefined)).toBe("agent-chat-3");
    expect(editorIdFor("new-draft")).toBe(DEFAULT_AGENT_CHAT_EDITOR_ID);
  });

  it("routes a notes command to the last active notes editor, else the new note editor", () => {
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["notes-list-a", "agent-chat-2"],
          lastActiveEditorId: "notes-list-a",
          activeEditorId: "agent-chat-2",
        }),
        request({ target: "notes", routing: "last-active-editor" }),
      ),
    ).toBe("notes-list-a");
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["agent-chat-2"],
          lastActiveEditorId: "notes-list-a",
          activeEditorId: "agent-chat-2",
        }),
        request({ target: "notes", routing: "last-active-editor" }),
      ),
    ).toBe(DEFAULT_NOTES_EDITOR_ID);
    expect(
      resolveDashboardEditorCommandEditorId(
        editorLookup({
          mountedEditorIds: ["notes-list-a"],
          lastActiveEditorId: "notes-list-a",
        }),
        request({ target: "notes", routing: "new-draft" }),
      ),
    ).toBe(DEFAULT_NOTES_EDITOR_ID);
  });
});
