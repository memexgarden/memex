// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { MemexEditorRef } from "@/features/editor/types";
import {
  CAPTURED_MESSAGE_ID_A,
  STEVE_JOBS_PARTIAL_BULLET,
  STEVE_JOBS_SECOND_BULLET,
  buildExecution,
  buildPersistedSteveJobsThread,
  makeExecutionEvent,
} from "./test-fixtures/ai-chat-stream-lifecycle-fixtures";
import { setupChatStreamLifecycleTest } from "./test-fixtures/ai-chat-stream-lifecycle-harness";
import {
  STEVE_JOBS_D_CONFERENCE_LOCALHOST_THREAD_ID as THREAD_ID,
  steveJobsDConferenceLocalhostUserMessage,
  steveJobsDConferenceLocalhostYoutubeEntity,
} from "./test-fixtures/steve-jobs-d-conference-localhost-copy";

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const FIRST_DRAFT = doc(STEVE_JOBS_PARTIAL_BULLET);
const LATEST_DRAFT = doc(STEVE_JOBS_SECOND_BULLET);
const SENT_CONTENT = steveJobsDConferenceLocalhostUserMessage.content;

type SetupOptions = Parameters<typeof setupChatStreamLifecycleTest>[0];

async function setup(options?: SetupOptions) {
  const test = await setupChatStreamLifecycleTest(options);
  onTestFinished(test.dispose);
  const { logic, globalLogic } = test;
  const showEditor = (messageId: number, content: JSONContent) => {
    globalLogic.registerEditor(logic.getEditorCacheId(String(messageId)), {
      isReady: () => true,
      isEmpty: () => false,
      getEditorJSONState: () => content,
      setContent: (next: JSONContent) => {
        content = next;
      },
      // The Logic calls only these editor methods here.
    } as unknown as MemexEditorRef);
  };
  const draft = () => logic.state.messages.at(-1)!;
  const typeDraft = (content: JSONContent) => {
    showEditor(draft().id, content);
    logic.handleMessageContentChanged(String(draft().id), content);
  };
  const completeReply = async () => {
    const stream = await test.streams.next();
    stream.push(
      makeExecutionEvent(stream.executionId, 1, {
        type: "message_completed",
        messageId: CAPTURED_MESSAGE_ID_A,
        text: STEVE_JOBS_PARTIAL_BULLET,
      }),
    );
    stream.complete();
  };
  return { ...test, showEditor, draft, typeDraft, completeReply };
}

/** A chat with this many of the saved messages, repeated as later turns. */
async function openSavedChat(messageCount: number) {
  const thread = buildPersistedSteveJobsThread();
  const [question, answer] = thread.messages;
  const messages = [question, answer, question, answer].map(
    (message, index) => ({
      ...message,
      id: `${THREAD_ID}:${message.role}:${index + 1}`,
      content: {
        ...message.content,
        metadata: {
          memex: {
            ...(message.content.metadata?.memex as object),
            legacy_message_id: index + 1,
          },
        },
      },
    }),
  );
  const test = await setup({
    deferStartExecution: true,
    persistedThreadEntities: [
      { ...thread, messages: messages.slice(0, messageCount) },
      steveJobsDConferenceLocalhostYoutubeEntity,
    ],
  });
  await test.logic.loadThread(THREAD_ID);
  expect(test.logic.state.messages).toHaveLength(messageCount + 1);
  return test;
}

/** Sends the first message, which reads the open page before it starts. */
async function sendWhilePageIsRead(
  opened?: Awaited<ReturnType<typeof setup>>,
  send?: () => Promise<void>,
) {
  const test = opened ?? (await setup());
  const page = {
    id: "http-206",
    type: "web",
    title: "206 Partial Content",
    unsaved: true,
    metadata: {
      url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/206",
    },
  } as unknown as ContentEntity;
  test.globalLogic.addContentEntitiesToCache([page]);
  test.globalLogic.activateViewerContent(page.id);
  const reading = Promise.withResolvers<void>();
  const read = Promise.withResolvers<{ text: string; html: string }>();
  test.globalLogic.registerReaderDocumentPagePart(() => page.id, {
    extractPageContent: () => {
      reading.resolve();
      return read.promise;
    },
    anchorAndScrollToSelector: async () => {},
  });
  const sending = send?.() ?? test.sendSteveJobsPrompt(1);
  await reading.promise;
  return { test, read, sending };
}

describe("AIChatLogic draft below a message that is sent", () => {
  it.each([
    { chat: "with a later turn", messageCount: 4, draftId: 5 },
    // The reply takes the ID of this draft.
    { chat: "without an answer", messageCount: 1, draftId: 3 },
  ])(
    "keeps the latest draft when the first message of a chat $chat is sent again",
    async ({ messageCount, draftId }) => {
      const test = await openSavedChat(messageCount);
      test.showEditor(1, SENT_CONTENT);
      if (messageCount > 1) test.showEditor(3, SENT_CONTENT);
      test.typeDraft(FIRST_DRAFT);

      const sending = test.logic.sendMessage(1, {
        bypassAuthGate: true,
        bypassClientActionGate: true,
      });
      const start = await test.pendingStarts.next();
      test.typeDraft(LATEST_DRAFT);
      start.resolve(buildExecution(start.request, start.actualExecutionId));
      await test.completeReply();
      await sending;

      expect(test.draft().content).toEqual(LATEST_DRAFT);
      expect(test.logic.state.messages.map(({ id }) => id)).toEqual([
        1,
        2,
        draftId,
      ]);
      expect(test.draft().llmMessage).toBeUndefined();
      expect(test.logic.state.editModes[draftId]).toBe("edit");
    },
  );

  it("keeps the draft when a message that no run accepted is sent again", async () => {
    const test = await setup({ deferStartExecution: true });
    const failing = test.sendSteveJobsPrompt(1);
    (await test.pendingStarts.next()).reject(new Error("Connection lost"));
    await failing;
    expect(test.logic.state.messages[0].persistedMessageId).toBeUndefined();
    test.showEditor(1, SENT_CONTENT);
    test.typeDraft(LATEST_DRAFT);

    const sending = test.logic.sendMessage(1, {
      bypassAuthGate: true,
      bypassClientActionGate: true,
    });
    const start = await test.pendingStarts.next();
    expect(test.draft().content).toEqual(LATEST_DRAFT);
    start.resolve(buildExecution(start.request, start.actualExecutionId));
    await test.completeReply();
    await sending;

    expect(test.draft().content).toEqual(LATEST_DRAFT);
  });

  it("keeps the sent and the typed text when the page cannot be read", async () => {
    const test = await setup();
    test.showEditor(1, SENT_CONTENT);
    const { read } = await sendWhilePageIsRead(test, () =>
      test.logic.sendMessage(1, {
        bypassAuthGate: true,
        bypassClientActionGate: true,
      }),
    );
    test.typeDraft(LATEST_DRAFT);
    read.reject(new Error("The page is closed"));
    await vi.waitFor(() => expect(test.logic.state.isStreaming).toBe(false));

    expect(test.startRequests).toEqual([]);
    expect(test.logic.state.messages).toHaveLength(1);
    expect(test.draft().content).toEqual({
      type: "doc",
      content: [
        ...(SENT_CONTENT.content ?? []),
        ...(LATEST_DRAFT.content ?? []),
      ],
    });
    expect(test.logic.state.editModes[1]).toBe("edit");
  });

  it("keeps the draft when a message that no run accepted fails again", async () => {
    const test = await setup({ deferStartExecution: true });
    const failing = test.sendSteveJobsPrompt(1);
    (await test.pendingStarts.next()).reject(new Error("Connection lost"));
    await failing;
    const { read } = await sendWhilePageIsRead(test);
    test.typeDraft(LATEST_DRAFT);
    read.reject(new Error("The page is closed"));
    await vi.waitFor(() => expect(test.logic.state.isStreaming).toBe(false));

    expect(test.draft()).toMatchObject({ content: LATEST_DRAFT });
    expect(test.logic.state.editModes[Number(test.draft().id)]).toBe("edit");
  });

  it("keeps the text typed while the page of a message is read", async () => {
    const { test, read, sending } = await sendWhilePageIsRead();
    test.typeDraft(LATEST_DRAFT);
    read.resolve({
      text: "206 Partial Content",
      html: "<p>206 Partial Content</p>",
    });
    await test.pendingStarts.next();

    expect(test.draft()).toMatchObject({ id: 3, content: LATEST_DRAFT });
    await test.completeReply();
    await sending;
  });

  it("keeps the text typed during a reply that completes", async () => {
    const test = await setup();
    const sending = test.sendSteveJobsPrompt(1);
    await test.pendingStarts.next();
    test.typeDraft(LATEST_DRAFT);
    await test.completeReply();
    await sending;

    expect(test.logic.state.isStreaming).toBe(false);
    expect(test.draft().content).toEqual(LATEST_DRAFT);
  });
});
