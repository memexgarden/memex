import { Effect } from "effect";
import type {
  ContentEntity,
  SelectorEntity,
} from "@app/common/features/page-interactions/types";
import {
  getContentEntityIdentityIds,
  resolveCurrentContentEntity,
} from "@/features/core/utils/content-entity-cache";
import { getMentionedContentIds } from "@/features/core/utils/mentioned-content-ids";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import {
  DEFAULT_AGENT_CHAT_EDITOR_ID,
  getAiChatEditorId,
} from "@/features/core/ui/components/shared-composer/types";
import {
  isInstantStartCommand,
  type EditorCommandRequest,
} from "@/features/dashboard/types";

/** The question has the first id and its reply the second. */
const DRAFT_EDITOR_ID_AFTER_START = getAiChatEditorId({ id: "3" });

interface OpenChat {
  findEditorId: () => string | null;
  getReferenceIds?: () => Iterable<string>;
  isSendingQuestion?: () => boolean;
  hasUnsentDraft?: () => boolean;
  /** Asks first when a new chat would drop unsent text. */
  confirmNewChat?: () => Effect.Effect<boolean, unknown>;
  /** Shows a queued question that starts a chat, and sends it. */
  startQueuedQuestion?: () => void;
}

/**
 * The AI chat editor that takes a passage or page from outside the chat. Only
 * the open chat knows it: the number of its draft grows with each message.
 */
export class AgentChatEditorTarget {
  private openChat: OpenChat | null = null;
  private isOfEarlierPage = false;
  private hasLeftPage = false;
  private readonly earlierPageIds = new Set<string>();

  constructor(
    /** The commands that no editor has finished yet. */
    private readonly getQueuedCommands: () => EditorCommandRequest[] = () => [],
  ) {}

  /** The open chat gives its editor. Returns the function that takes it back. */
  setOpenChat(openChat: OpenChat): () => void {
    this.openChat = openChat;
    return () => {
      if (this.openChat === openChat) this.openChat = null;
    };
  }

  /** The draft of a new chat while no chat is open. */
  getEditorId(): string {
    if (this.openChat) {
      return this.openChat.findEditorId() ?? DEFAULT_AGENT_CHAT_EDITOR_ID;
    }
    return this.getQueuedStart()
      ? DRAFT_EDITOR_ID_AFTER_START
      : DEFAULT_AGENT_CHAT_EDITOR_ID;
  }

  /**
   * Whether a question about a page is not with the background yet. A new chat
   * stops it until then. After that it finishes without the chat.
   */
  isSendingQuestion(): boolean {
    return (
      this.openChat?.isSendingQuestion?.() === true ||
      this.getQueuedStart() != null
    );
  }

  /** Whether the open chat holds text or a reference that the person added. */
  hasUnsentDraft(): boolean {
    return this.openChat?.hasUnsentDraft?.() === true;
  }

  /** The question that starts the next chat and is not sent yet. */
  getQueuedStart(): EditorCommandRequest | undefined {
    return this.getQueuedCommands().find(isInstantStartCommand);
  }

  /** Whether the question that is not sent yet is about the same content. */
  isStartQueuedAbout(request: EditorCommandRequest): boolean {
    const queued = this.getQueuedStart();
    if (!queued) return false;
    const queuedIds = queued.operations.flatMap(getOperationReferenceIds);
    const ids = request.operations.flatMap(getOperationReferenceIds);
    return ids.length === 0 || ids.some((id) => queuedIds.includes(id));
  }

  /** A closed chat takes the question when it opens. */
  startQueuedQuestion(): void {
    this.openChat?.startQueuedQuestion?.();
  }

  /** Whether a new chat can take the place of the open one. */
  confirmNewChat(): Effect.Effect<boolean, unknown> {
    return this.openChat?.confirmNewChat?.() ?? Effect.succeed(true);
  }

  /** The tab opens another page, and the chat stays open. */
  leavePage(pageIds: Iterable<string> = []): void {
    this.hasLeftPage = true;
    if (!this.openChat) return;
    this.isOfEarlierPage = true;
    for (const id of pageIds) this.earlierPageIds.add(id);
  }

  /** The pages that the tab left since the person last used the chat. */
  getEarlierPageIds(): ReadonlySet<string> {
    return this.earlierPageIds;
  }

  /** A new chat starts, or the person sends a message. */
  markUsedOnPage(): void {
    this.isOfEarlierPage = false;
    this.earlierPageIds.clear();
  }

  /**
   * A question about a page starts the chat. It waits for the chat to open, so
   * the tab can show another page by then. Without a reference, or before the
   * tab leaves its first page, it is about the open page.
   */
  markPageQuestionSent(
    referenceIds: string[],
    state: Parameters<typeof resolveCurrentContentEntity>[0],
  ): void {
    const pageIds = getContentEntityIdentityIds(
      resolveCurrentContentEntity(state),
    );
    const isAboutOpenPage = referenceIds.some((id) => {
      const entity = state.contentEntities[id];
      return (
        pageIds.has(id) ||
        (entity?.type === "selector" &&
          pageIds.has((entity as ContentEntity as SelectorEntity).target_id))
      );
    });
    this.isOfEarlierPage =
      this.hasLeftPage && referenceIds.length > 0 && !isAboutOpenPage;
  }

  /** Whether the chat was last used on a page that the tab left. */
  isFromEarlierPage(): boolean {
    return this.isOfEarlierPage;
  }

  /**
   * Whether a request about the open video starts a new chat. YouTube keeps the
   * chat about the earlier video open, and each video has its own.
   */
  isFromEarlierVideo(): boolean {
    return (
      this.isOfEarlierPage &&
      Boolean(extractYoutubeIdFromUrl(window.location.href))
    );
  }

  /**
   * The content that the open chat shows, with the pages of its passages. The
   * chat shows a queued question as sent, before its messages contain it.
   */
  pickReferencedEntities<Entity extends ContentEntity>(
    entities: Readonly<Record<string, Entity>>,
  ): Record<string, Entity> {
    const picked: Record<string, Entity> = {};
    const pick = (id: string | undefined) => {
      const entity = id ? entities[id] : undefined;
      if (!id || !entity || picked[id]) return;
      picked[id] = entity;
      if (entity.type === "selector") {
        pick((entity as ContentEntity as SelectorEntity).target_id);
      }
    };
    for (const id of this.openChat?.getReferenceIds?.() ?? []) pick(id);
    for (const { operations } of this.getQueuedCommands()) {
      for (const id of operations.flatMap(getOperationReferenceIds)) pick(id);
    }
    return picked;
  }
}

function getOperationReferenceIds(
  operation: EditorCommandRequest["operations"][number],
): string[] {
  if (operation.type === "insertReference") return [operation.contentEntityId];
  return operation.type === "setDocumentContent"
    ? getMentionedContentIds(operation.content)
    : [];
}
