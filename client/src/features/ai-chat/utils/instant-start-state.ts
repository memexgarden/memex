import type { JSONContent } from "@tiptap/core";
import type { LegacyChatMessageEntity as ChatMessageEntity } from "@app/common/features/ai-chat/types";
import {
  ASK_INSTANT_EXECUTE_FALLBACK_PROMPT,
  createPromptParagraph,
  type EditorCommandRequest,
} from "@/features/dashboard/types";
import { EMPTY_DOC } from "../ui/chat-content-helpers";
import {
  initializeCopyMenuStates,
  initializeEditModes,
  initializeSearchStates,
  initializeTagPickerStates,
} from "../ui/chat-message-helpers";
import type { AIChatGlobalState, AIChatState } from "../ui/ai-chat-logic-types";

/** The message that holds the question of an instant start. */
export const INSTANT_START_MESSAGE_ID = 1;

/** The state that belongs to the messages, with the draft open for typing. */
export const createMessagesState = (messages: ChatMessageEntity[]) => ({
  messages,
  editModes: initializeEditModes(messages),
  isSearchOpen: initializeSearchStates(messages),
  isTagPickerOpen: initializeTagPickerStates(messages),
  isCopyMenuOpen: initializeCopyMenuStates(messages),
});

/** Undefined until the page read the prompts of the person. */
const getKnownDefaultPrompt = ({
  defaultPrompt,
  user,
}: Pick<AIChatGlobalState, "defaultPrompt" | "user">): string | undefined =>
  defaultPrompt && defaultPrompt.userId === user?.id
    ? defaultPrompt.text || ASK_INSTANT_EXECUTE_FALLBACK_PROMPT
    : undefined;

export const withPrompt = (
  question: JSONContent,
  prompt: string,
): JSONContent => ({
  ...question,
  content: [...(question.content ?? []), createPromptParagraph(prompt)],
});

/**
 * A question that starts the chat has the messages of a sent one from its
 * first frame. The draft has the id that it keeps after the send, so the
 * composer and its editor stay.
 */
export function createInstantStartState(
  command: EditorCommandRequest,
  globalState: Pick<AIChatGlobalState, "defaultPrompt" | "user">,
  draftContent: ChatMessageEntity["content"] = EMPTY_DOC,
): Pick<
  AIChatState,
  "instantStart" | keyof ReturnType<typeof createMessagesState>
> {
  const question = command.operations.find(
    (operation) => operation.type === "setDocumentContent",
  );
  const content = question?.content ?? EMPTY_DOC;
  const prompt = command.needsDefaultPrompt
    ? getKnownDefaultPrompt(globalState)
    : undefined;
  return {
    instantStart: {
      commandId: command.id ?? 0,
      needsDefaultPrompt: command.needsDefaultPrompt === true && !prompt,
    },
    ...createMessagesState([
      {
        id: INSTANT_START_MESSAGE_ID,
        content: prompt ? withPrompt(content, prompt) : content,
        llmMessage: { role: "user", content: "" },
      },
      { id: INSTANT_START_MESSAGE_ID + 1, content: EMPTY_DOC },
      { id: INSTANT_START_MESSAGE_ID + 2, content: draftContent },
    ]),
  };
}
