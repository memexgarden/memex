import { DEFAULT_AGENT_CHAT_EDITOR_ID } from "@/features/core/ui/components/shared-composer/types";

/**
 * The AI chat editor that takes a passage or page from outside the chat. Only
 * the open chat knows it: the number of its draft grows with each message.
 */
export class AgentChatEditorTarget {
  private findEditorId: (() => string | null) | null = null;

  /** The open chat gives its editor. Returns the function that takes it back. */
  setOpenChat(findEditorId: () => string | null): () => void {
    this.findEditorId = findEditorId;
    return () => {
      if (this.findEditorId === findEditorId) this.findEditorId = null;
    };
  }

  /** The draft of a new chat while no chat is open. */
  getEditorId(): string {
    return this.findEditorId?.() ?? DEFAULT_AGENT_CHAT_EDITOR_ID;
  }
}
