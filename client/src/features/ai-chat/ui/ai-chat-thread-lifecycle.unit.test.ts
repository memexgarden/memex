// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Effect } from "effect";
import type { JSONContent } from "@tiptap/core";
import type { MemexEditorRef } from "@/features/editor/types";
import type { AIChatState } from "./ai-chat-logic-types";
import {
  STEVE_JOBS_D_CONFERENCE_LOCALHOST_THREAD_ID,
  steveJobsDConferenceLocalhostYoutubeEntity as VIDEO,
} from "./test-fixtures/steve-jobs-d-conference-localhost-copy";
import { setupChatStreamLifecycleTest } from "./test-fixtures/ai-chat-stream-lifecycle-harness";

const THREAD_ID = STEVE_JOBS_D_CONFERENCE_LOCALHOST_THREAD_ID;

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const references = (...contentIds: string[]): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: contentIds.map((contentId) => ({
        type: "memex-inline-reference",
        attrs: { contentId },
      })),
    },
  ],
});

async function setup(
  options?: Parameters<typeof setupChatStreamLifecycleTest>[0],
) {
  const test = await setupChatStreamLifecycleTest(options);
  onTestFinished(test.dispose);
  const unmountDialog = test.logic.plugins.confirmation.mountDialog();
  onTestFinished(unmountDialog);
  return test;
}

function threadState(state: Readonly<AIChatState>) {
  return {
    threadId: state.threadId,
    threadLoadState: state.threadLoadState,
    threadLoadError: state.threadLoadError,
    loadingThreadId: state.loadingThreadId,
    messageRoles: state.messages.map(
      (message) => message.llmMessage?.role ?? "draft",
    ),
    isHistoryOnlyThread: state.isHistoryOnlyThread,
    deletingThreadId: state.deletingThreadId,
  };
}

function typeIntoDraft(
  test: Awaited<ReturnType<typeof setup>>,
  text: string,
): void {
  const { logic, globalLogic } = test;
  const draft = logic.state.messages.at(-1);
  if (!draft) throw new Error("Expected a draft");
  const content = doc(text);
  const editor = {
    getEditorJSONState: () => content,
    setContent: () => undefined,
  };
  // The Logic uses only these editor methods here.
  globalLogic.registerEditor(
    logic.getEditorCacheId(draft.id.toString()),
    editor as unknown as MemexEditorRef,
  );
  logic.handleMessageContentChanged(draft.id.toString(), content);
}

describe("AIChatLogic thread lifecycle", () => {
  it("disables a new chat while the fresh draft is blank", async () => {
    const { logic } = await setup();

    expect(logic.isNewThreadDisabled).toBe(true);
    expect(logic.getDraftTransferState()).toMatchInlineSnapshot(`
      {
        "hasStructuredReferences": false,
        "text": "",
      }
    `);

    // In an open thread, a blank draft needs no confirmation for a new chat.
    await logic.loadThread(THREAD_ID);
    const generation = logic.state.draftEditorGeneration;
    await logic.createNewThreadWithConfirmation();
    expect(logic.plugins.confirmation.state.request).toBeNull();
    expect(logic.state.draftEditorGeneration).toBe(generation + 1);
  });

  it("loads a stored thread and starts a new chat after it", async () => {
    const { logic, getThreadCalls } = await setup();

    await logic.loadThread(THREAD_ID);
    expect(getThreadCalls).toContain(THREAD_ID);
    expect(threadState(logic.state)).toMatchInlineSnapshot(`
      {
        "deletingThreadId": undefined,
        "isHistoryOnlyThread": false,
        "loadingThreadId": undefined,
        "messageRoles": [
          "user",
          "assistant",
          "draft",
        ],
        "threadId": "4f30fc7a-77fb-4b17-8628-cf60310df458",
        "threadLoadError": null,
        "threadLoadState": "success",
      }
    `);
    expect(logic.isNewThreadDisabled).toBe(false);

    const generation = logic.state.draftEditorGeneration;
    await logic.createNewThread();
    expect(threadState(logic.state)).toMatchInlineSnapshot(`
      {
        "deletingThreadId": undefined,
        "isHistoryOnlyThread": false,
        "loadingThreadId": undefined,
        "messageRoles": [
          "draft",
        ],
        "threadId": undefined,
        "threadLoadError": null,
        "threadLoadState": "pristine",
      }
    `);
    expect(logic.state.draftEditorGeneration).toBe(generation + 1);
  });

  it("shows an error for a thread that it cannot find", async () => {
    const { logic } = await setup({ getThread: async () => null });

    await logic.loadThread("missing-thread");

    expect(threadState(logic.state)).toMatchInlineSnapshot(`
      {
        "deletingThreadId": undefined,
        "isHistoryOnlyThread": false,
        "loadingThreadId": undefined,
        "messageRoles": [
          "draft",
        ],
        "threadId": "missing-thread",
        "threadLoadError": "Thread not found.",
        "threadLoadState": "error",
      }
    `);
  });

  it("shows an error for a thread that fails to load", async () => {
    const { logic } = await setup({
      getThread: async () => {
        throw new Error("Thread storage is offline");
      },
    });

    await logic.loadThread("broken-thread");

    expect(threadState(logic.state)).toMatchInlineSnapshot(`
      {
        "deletingThreadId": undefined,
        "isHistoryOnlyThread": false,
        "loadingThreadId": undefined,
        "messageRoles": [
          "draft",
        ],
        "threadId": "broken-thread",
        "threadLoadError": "Thread storage is offline",
        "threadLoadState": "error",
      }
    `);
  });

  it("asks before a new chat discards the draft", async () => {
    const test = await setup();
    const { logic } = test;
    typeIntoDraft(test, "unsent draft");
    expect(logic.getDraftTransferState()).toMatchInlineSnapshot(`
      {
        "hasStructuredReferences": false,
        "text": "unsent draft",
      }
    `);
    const generation = logic.state.draftEditorGeneration;

    const cancelled = logic.createNewThreadWithConfirmation();
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    expect(logic.plugins.confirmation.state.request).toMatchInlineSnapshot(`
      {
        "confirmLabel": "Discard",
        "description": "Start a new chat and discard the current draft?",
        "title": "Discard draft",
      }
    `);
    logic.plugins.confirmation.cancel();
    await cancelled;
    expect(logic.state.draftEditorGeneration).toBe(generation);

    const confirmed = logic.createNewThreadWithConfirmation();
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    logic.plugins.confirmation.confirm();
    await confirmed;
    expect(logic.state.draftEditorGeneration).toBe(generation + 1);
  });

  it("keeps the draft when the open chat is selected in the history", async () => {
    const test = await setup();
    const { logic, getThreadCalls } = test;
    await logic.loadThread(THREAD_ID);
    typeIntoDraft(test, "unsent draft");
    const { messages } = logic.state;

    await logic.openHistoryThread(THREAD_ID);

    expect(getThreadCalls).toEqual([THREAD_ID]);
    expect(logic.state.messages).toBe(messages);
    expect(logic.plugins.confirmation.state.request).toBeNull();
  });

  it("opens a chat from the history without a question when the draft holds only the open page", async () => {
    const { logic, globalLogic } = await setup();
    globalLogic.addContentEntitiesToCache([VIDEO]);
    globalLogic.setCurrentContentEntity(VIDEO.id);
    logic.handleMessageContentChanged(
      String(logic.state.messages.at(-1)?.id),
      references(VIDEO.id),
    );

    await logic.openHistoryThread(THREAD_ID);

    expect(logic.plugins.confirmation.state.request).toBeNull();
    expect(logic.state.threadId).toBe(THREAD_ID);
  });

  it.each([
    { draft: "a reference that was chosen", ids: ["chosen"] },
    { draft: "the open page and another one", ids: [VIDEO.id, "chosen"] },
  ])("asks before the history discards $draft", async ({ ids }) => {
    const { logic, globalLogic } = await setup();
    globalLogic.addContentEntitiesToCache([VIDEO]);
    globalLogic.setCurrentContentEntity(VIDEO.id);
    logic.handleMessageContentChanged(
      String(logic.state.messages.at(-1)?.id),
      references(...ids),
    );
    const { messages } = logic.state;

    const opening = logic.openHistoryThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).toMatchObject({
        title: "Discard draft",
      }),
    );
    logic.plugins.confirmation.cancel();
    await opening;

    expect(logic.state.messages).toBe(messages);
  });

  it("asks before another chat from the history discards the draft", async () => {
    const test = await setup();
    const { logic } = test;
    typeIntoDraft(test, "unsent draft");
    const { messages } = logic.state;

    const cancelled = logic.openHistoryThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).toEqual({
        title: "Discard draft",
        description: "Open this chat and discard the current draft?",
        confirmLabel: "Discard",
      }),
    );
    logic.plugins.confirmation.cancel();
    await cancelled;
    expect(logic.state.messages).toBe(messages);

    const confirmed = logic.openHistoryThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    logic.plugins.confirmation.confirm();
    await confirmed;
    expect(logic.state.threadId).toBe(THREAD_ID);
  });

  it.each([
    {
      action: "a new chat",
      open: "createNewThreadWithConfirmation",
      question: "Start a new chat and discard the queued messages?",
    },
    {
      action: "a chat from the history",
      open: "openHistoryThread",
      question: "Open this chat and discard the queued messages?",
    },
  ] as const)(
    "asks before $action discards queued messages",
    async ({ open, question }) => {
      const test = await setup();
      const { logic } = test;
      void test.sendSteveJobsPrompt(1);
      await test.streams.next();
      typeIntoDraft(test, "queued text");
      logic.followUpQueue.sendFollowUpWhileRunning(
        Number(logic.state.messages.at(-1)?.id),
        true,
      );
      const queue = logic.state.queuedFollowUpMessages;
      expect(queue).toHaveLength(1);

      const opening = logic[open](THREAD_ID);
      await vi.waitFor(() =>
        expect(logic.plugins.confirmation.state.request).toEqual({
          title: "Discard queued messages",
          description: question,
          confirmLabel: "Discard",
        }),
      );
      logic.plugins.confirmation.cancel();
      await opening;
      expect(logic.state.queuedFollowUpMessages).toBe(queue);
    },
  );

  it("asks before a question about another video discards the text of the open chat", async () => {
    const test = await setup();
    const { logic, globalLogic } = test;
    const { agentChatEditor } = globalLogic;
    const confirmNewChat = () =>
      Effect.runPromise(agentChatEditor.confirmNewChat());
    const answerDiscard = async () => {
      await vi.waitFor(() =>
        expect(logic.plugins.confirmation.state.request).not.toBeNull(),
      );
      logic.plugins.confirmation.cancel();
    };
    logic.handleMessageContentChanged(
      String(logic.state.messages.at(-1)?.id),
      references(VIDEO.id),
    );
    // The person chose this video.
    expect(agentChatEditor.hasUnsentDraft()).toBe(true);
    const askingAboutChosen = confirmNewChat();
    await answerDiscard();
    expect(await askingAboutChosen).toBe(false);
    // Ask AI added it by itself, because it was the open page.
    agentChatEditor.leavePage([VIDEO.id]);
    expect(agentChatEditor.hasUnsentDraft()).toBe(false);
    expect(await confirmNewChat()).toBe(true);

    void test.sendSteveJobsPrompt(1);
    await test.streams.next();
    typeIntoDraft(test, "queued text");
    logic.followUpQueue.sendFollowUpWhileRunning(
      Number(logic.state.messages.at(-1)?.id),
      true,
    );
    typeIntoDraft(test, "unsent draft");
    const asking = confirmNewChat();
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).toMatchObject({
        description:
          "Start a new chat and discard the current draft and the queued messages?",
      }),
    );
    logic.plugins.confirmation.cancel();
    expect(await asking).toBe(false);
  });

  it("deletes the open thread after confirmation and starts a new chat", async () => {
    const { logic, deletedThreadIds } = await setup();
    await logic.loadThread(THREAD_ID);

    const deleting = logic.deleteThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    expect(logic.plugins.confirmation.state.request).toMatchInlineSnapshot(`
      {
        "description": "Do you really want to delete this chat?",
      }
    `);
    logic.plugins.confirmation.confirm();
    await deleting;

    expect(deletedThreadIds).toEqual([THREAD_ID]);
    expect(threadState(logic.state)).toMatchInlineSnapshot(`
      {
        "deletingThreadId": undefined,
        "isHistoryOnlyThread": false,
        "loadingThreadId": undefined,
        "messageRoles": [
          "draft",
        ],
        "threadId": undefined,
        "threadLoadError": null,
        "threadLoadState": "pristine",
      }
    `);
    expect(logic.state.deleteThreadState).toMatchInlineSnapshot(`"success"`);
  });

  it("keeps the thread when the deletion is cancelled", async () => {
    const { logic, deletedThreadIds } = await setup();
    await logic.loadThread(THREAD_ID);

    const deleting = logic.deleteThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    logic.plugins.confirmation.cancel();
    await deleting;

    expect(deletedThreadIds).toEqual([]);
    expect(logic.state.threadId).toBe(THREAD_ID);
  });

  it("shows a failed deletion", async () => {
    const { logic } = await setup({
      deleteThread: async () => {
        throw new Error("Delete is not allowed");
      },
    });
    await logic.loadThread(THREAD_ID);

    const deleting = logic.deleteThread(THREAD_ID);
    await vi.waitFor(() =>
      expect(logic.plugins.confirmation.state.request).not.toBeNull(),
    );
    logic.plugins.confirmation.confirm();
    await deleting.catch(() => undefined);

    expect({
      threadId: logic.state.threadId,
      deletingThreadId: logic.state.deletingThreadId,
      deleteThreadState: logic.state.deleteThreadState,
    }).toMatchInlineSnapshot(`
      {
        "deleteThreadState": "error",
        "deletingThreadId": undefined,
        "threadId": "4f30fc7a-77fb-4b17-8628-cf60310df458",
      }
    `);
  });
});
