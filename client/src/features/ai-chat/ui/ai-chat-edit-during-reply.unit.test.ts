// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished } from "vitest";
import {
  CAPTURED_MESSAGE_ID_A,
  STEVE_JOBS_PARTIAL_BULLET,
  STEVE_JOBS_SECOND_BULLET,
  makeExecutionEvent,
} from "./test-fixtures/ai-chat-stream-lifecycle-fixtures";
import type { ControlledExecutionStream } from "./test-fixtures/ai-chat-execution-stream";
import { setupChatStreamLifecycleTest } from "./test-fixtures/ai-chat-stream-lifecycle-harness";

const SENT_MESSAGE_ID = 1;
const EDITED_CONTENT = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: STEVE_JOBS_SECOND_BULLET }],
    },
  ],
};

function failRun(stream: ControlledExecutionStream, sequence: number) {
  stream.push(
    makeExecutionEvent(stream.executionId, sequence, {
      type: "error",
      error: {
        code: "provider_unavailable",
        message: "Provider connection lost",
        retryable: false,
      },
    }),
  );
  stream.complete();
}

async function editSentMessageDuringReply() {
  const ctx = await setupChatStreamLifecycleTest({
    deferPrepareReferences: true,
  });
  onTestFinished(ctx.dispose);
  const reply = ctx.sendSteveJobsPrompt(SENT_MESSAGE_ID);
  (await ctx.pendingPreparations.next()).resolve(ctx.defaultPreparationOutput);
  await ctx.pendingStarts.next();
  const stream = await ctx.streams.next();
  const push = (
    sequence: number,
    type: "message_delta" | "message_completed",
  ) =>
    stream.push(
      makeExecutionEvent(stream.executionId, sequence, {
        type,
        messageId: CAPTURED_MESSAGE_ID_A,
        text: STEVE_JOBS_PARTIAL_BULLET,
      }),
    );
  push(1, "message_delta");
  await ctx.waitForPartialMarkdown();
  const sentMessage = () =>
    ctx.logic.state.messages.find(({ id }) => id === SENT_MESSAGE_ID);
  const originalContent = sentMessage()?.content;
  ctx.logic.setEditMode(String(SENT_MESSAGE_ID), "edit");
  ctx.logic.handleMessageContentChanged(
    String(SENT_MESSAGE_ID),
    EDITED_CONTENT,
  );
  return {
    ...ctx,
    completeReply: async () => {
      push(2, "message_completed");
      stream.complete();
      await reply;
    },
    failReply: async () => {
      failRun(stream, 2);
      await reply;
    },
    originalContent,
    sentMessage,
  };
}

describe("AIChatLogic message edit during a reply", () => {
  it.each(["completeReply", "failReply"] as const)(
    "keeps the open edit of a sent message and its text after %s",
    async (endReply) => {
      const test = await editSentMessageDuringReply();
      await test[endReply]();

      expect(test.logic.state.isStreaming).toBe(false);
      expect(test.logic.state.editModes).toMatchObject({
        1: "edit",
        2: "view",
      });
      expect(test.sentMessage()?.content).toEqual(EDITED_CONTENT);
    },
  );

  // The queue sends its next message in the same way.
  const sendQueuedFollowUp = (
    test: Awaited<ReturnType<typeof editSentMessageDuringReply>>,
  ) => test.sendSteveJobsPrompt(3);

  it("keeps the edit open when the user runs the message again too early", async () => {
    const test = await editSentMessageDuringReply();
    const message = test.sentMessage();
    if (!message) throw new Error("Expected the sent message");
    test.logic.composer.confirmMessage(message, {
      index: 0,
      isLastMessage: false,
      debugAskAIEnabled: false,
    });
    await test.completeReply();

    expect(test.logic.state.editModes[SENT_MESSAGE_ID]).toBe("edit");
    expect(test.sentMessage()?.content).toEqual(EDITED_CONTENT);
  });

  it("keeps the open edit when a queued follow-up is sent", async () => {
    const test = await editSentMessageDuringReply();
    await test.completeReply();
    void sendQueuedFollowUp(test);
    await test.pendingPreparations.next();

    expect(test.logic.state.isStreaming).toBe(true);
    expect(test.logic.state.editModes).toMatchObject({
      1: "edit",
      3: "view",
      5: "edit",
    });
    expect(test.sentMessage()?.content).toEqual(EDITED_CONTENT);
  });

  it.each(["completes", "fails"])(
    "keeps the text of an edit cancelled during a queued follow-up that %s",
    async (end) => {
      const test = await editSentMessageDuringReply();
      await test.completeReply();
      const followUp = sendQueuedFollowUp(test);
      (await test.pendingPreparations.next()).resolve(
        test.defaultPreparationOutput,
      );
      const stream = await test.streams.next();
      test.logic.cancelMessageEdit(String(SENT_MESSAGE_ID));
      if (end === "completes") {
        stream.push(
          makeExecutionEvent(stream.executionId, 1, {
            type: "message_completed",
            messageId: CAPTURED_MESSAGE_ID_A,
            text: STEVE_JOBS_PARTIAL_BULLET,
          }),
        );
        stream.complete();
      } else {
        failRun(stream, 1);
      }
      await followUp;

      expect(test.logic.state.isStreaming).toBe(false);
      expect(test.logic.state.editModes[SENT_MESSAGE_ID]).toBe("view");
      expect(test.sentMessage()?.content).toEqual(test.originalContent);
    },
  );
});
