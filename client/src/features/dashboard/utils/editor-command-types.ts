import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { JSONContent } from "@tiptap/core";

export type AgentChatEditorCommandTarget = "agent-chat";
export type EditorCommandTarget =
  AgentChatEditorCommandTarget | "notes" | "editor";
export type EditorCommandRouting =
  "last-active-editor" | "new-draft" | "explicit";

export type EditorConfirmEditOptions = {
  instantExecute?: boolean;
  saveAsPrivate?: boolean;
  userActionId?: string;
};

export type EditorOperation =
  | {
      type: "setDocumentContent";
      content: JSONContent;
      contentEntities?: ContentEntity[];
    }
  | {
      type: "insertReference";
      contentEntityId: ContentEntity["id"];
      tagId?: string;
      contentEntity?: ContentEntity;
      searchChunkContext?: string;
      onlyIfEditorEmpty?: boolean;
      /** Adds nothing when it is the current page and the draft has it. */
      keepSinglePageReference?: boolean;
    }
  | {
      type: "appendHtml";
      html: string;
      plainText?: string;
    }
  | {
      type: "focus";
      mode?: "focus" | "focusWithoutHostScroll" | "focusEndWithoutHostScroll";
      force?: boolean;
    }
  | {
      type: "confirmEdit";
      options?: EditorConfirmEditOptions;
    }
  | {
      type: "clearContent";
    };

export type EditorCommandPostAction = {
  type: "sendAgentChatMessage";
  bypassAuthGate?: boolean;
  bypassClientActionGate?: boolean;
  providerRuntimeConnectionId?: string;
};

export type EditorCommandRequest = {
  id?: number;
  target: EditorCommandTarget;
  routing?: EditorCommandRouting;
  editorId?: string;
  threadId?: string;
  messageId?: number;
  operations: EditorOperation[];
  skipIfAgentThreadExists?: boolean;
  /** With `skipIfAgentThreadExists`, text that was not sent counts too. */
  showsUnsentDraft?: boolean;
  /** A chat about an earlier YouTube video gives way to a new one. */
  isAboutOpenPage?: boolean;
  requireReady?: boolean;
  requireEmpty?: boolean;
  timeoutMs?: number;
  /** The question has only its reference yet. The chat adds the prompt. */
  needsDefaultPrompt?: boolean;
  postAction?: EditorCommandPostAction;
};

export const createPromptParagraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

/** A question that starts a new chat by itself, without the composer. */
export function isInstantStartCommand({
  operations,
  routing,
  target,
}: EditorCommandRequest): boolean {
  return (
    isAgentChatEditorCommandTarget(target) &&
    routing === "new-draft" &&
    operations.some(
      (operation) =>
        operation.type === "confirmEdit" &&
        operation.options?.instantExecute === true,
    )
  );
}

export function isAgentChatEditorCommandTarget(
  target: EditorCommandTarget,
): target is AgentChatEditorCommandTarget {
  return target === "agent-chat";
}
