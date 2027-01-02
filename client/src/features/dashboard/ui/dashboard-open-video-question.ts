import { Effect } from "effect";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import { pollWhile } from "@/features/core/utils/poll-while";
import type {
  EditorCommandRequest,
  EditorOperation,
} from "../utils/editor-command-types";

/** After that the earlier question stays, and the person hears about it. */
const MAX_SEND_WAIT_MS = 30_000;

interface OpenVideoQuestionContext {
  agentChat: Pick<
    ExtUIContextType["globalLogic"]["agentChatEditor"],
    "isFromEarlierVideo" | "isSendingQuestion"
  >;
  events: ExtUIContextType["events"];
  showChat: () => void;
  getUserId: () => string | undefined;
  signal: AbortSignal;
}

/**
 * Each video has its own chat, so a question about the open video starts a new
 * one. The earlier question finishes in the cloud, but only once the background
 * has it, so the new chat waits. Null means that there is nothing to ask.
 */
export function prepareOpenVideoQuestion(
  request: EditorCommandRequest,
  { agentChat, events, getUserId, showChat, signal }: OpenVideoQuestionContext,
): Effect.Effect<EditorCommandRequest | null> {
  return Effect.gen(function* () {
    if (!request.isAboutOpenPage || !agentChat.isFromEarlierVideo()) {
      return request;
    }
    if (agentChat.isSendingQuestion()) {
      showChat();
      const userId = getUserId();
      const videoId = getOpenVideoId();
      const hasLeft = () => getOpenVideoId() !== videoId;
      yield* pollWhile(
        () => !hasLeft() && agentChat.isSendingQuestion(),
        MAX_SEND_WAIT_MS,
      );
      // The next account must not get the question.
      if (signal.aborted || getUserId() !== userId) return null;
      // The question is about the video that the person left meanwhile.
      if (hasLeft()) return null;
      if (agentChat.isSendingQuestion()) {
        events.emitDetached({
          type: "showError",
          errorCategory: "yellow",
          message:
            "The question about the earlier video is still on its way. Try again in a moment.",
        });
        return null;
      }
      // An earlier press started the new chat meanwhile.
      if (!agentChat.isFromEarlierVideo()) return null;
    }
    return {
      ...request,
      routing: "new-draft",
      editorId: undefined,
      skipIfAgentThreadExists: false,
      operations: request.operations.map(toDraftOperation),
    };
  });
}

const getOpenVideoId = () => extractYoutubeIdFromUrl(window.location.href);

/** The reference opens the draft of the new chat. */
function toDraftOperation(operation: EditorOperation): EditorOperation {
  if (operation.type === "insertReference") {
    return { ...operation, keepSinglePageReference: true };
  }
  return operation.type === "focus"
    ? { ...operation, mode: "focusEndWithoutHostScroll" }
    : operation;
}
