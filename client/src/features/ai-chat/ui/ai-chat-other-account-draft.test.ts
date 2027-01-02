import { expect, it, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { MemexEditorRef } from "@/features/editor/types";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { getTextContent } from "./chat-message-helpers";
import { setupChatAccounts } from "./test-fixtures/ai-chat-accounts-app";

runOnTestServer();

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const SENT = "What does Steve Jobs say first?";
const TYPED = "And what does he say about the iPad?";

it("keeps a message to the chat of another user when its page cannot be read", async () => {
  const app = await setupChatAccounts();
  // The preparation of each message logs how long it took.
  vi.spyOn(app.services.logger, "warn").mockReturnValue();
  const threadId = await app.saveThread(app.second);
  // The second account shares the chat with the first one.
  await app.sql.query(
    `with resource as (
       insert into public.shared_resources
         (owner_user_id, resource_type, resource_id, access_mode)
       values ($1, 'library_entry', $2, 'granted') returning id
     )
     insert into public.shared_resource_grants (shared_resource_id, grantee_user_id)
     select id, $3 from resource`,
    [app.second.user.id, threadId, app.first.user.id],
  );
  const { globalLogic } = app;
  const logic = await app.openChat();
  await logic.loadThread(threadId);
  expect(logic.state).toMatchObject({ threadId, threadLoadState: "success" });
  expect(logic.state.messages).toHaveLength(1);

  const page = {
    id: "http-206",
    type: "web",
    title: "206 Partial Content",
    unsaved: true,
    metadata: {
      url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/206",
    },
  } as unknown as ContentEntity;
  globalLogic.addContentEntitiesToCache([page]);
  globalLogic.activateViewerContent(page.id);
  const reading = Promise.withResolvers<void>();
  const read = Promise.withResolvers<{ text: string; html: string }>();
  globalLogic.registerReaderDocumentPagePart(() => page.id, {
    extractPageContent: () => {
      reading.resolve();
      return read.promise;
    },
    anchorAndScrollToSelector: async () => {},
  });
  void logic.sendMessage(1, {
    queuedContent: doc(SENT),
    bypassClientActionGate: true,
  });
  await reading.promise;
  const draft = () => logic.state.messages.at(-1)!;
  globalLogic.registerEditor(logic.getEditorCacheId(String(draft().id)), {
    isReady: () => true,
    isEmpty: () => false,
    getEditorJSONState: () => doc(TYPED),
    setContent: () => undefined,
  } as unknown as MemexEditorRef);
  logic.handleMessageContentChanged(String(draft().id), doc(TYPED));
  read.reject(new Error("The page is closed"));

  await vi.waitFor(() =>
    expect(getTextContent(draft().content)).toBe(SENT + TYPED),
  );
  expect(logic.state.threadId).toBeUndefined();
  expect(logic.state.messages).toHaveLength(1);
  expect(app.server.runs).toEqual([]);
}, 30_000);
