// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import type { JSONContent } from "@tiptap/core";
import type { MemexEditorRef } from "@/features/editor/types";
import { MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE } from "@/features/mobile-browser/types";
import {
  DEMO_USER,
  makeCompletedExecutionEvent,
} from "./test-fixtures/ai-chat-stream-lifecycle-fixtures";
import { setupChatStreamLifecycleTest } from "./test-fixtures/ai-chat-stream-lifecycle-harness";
import {
  STEVE_JOBS_D_CONFERENCE_LOCALHOST_THREAD_ID,
  steveJobsDConferenceLocalhostYoutubeEntity as VIDEO,
} from "./test-fixtures/steve-jobs-d-conference-localhost-copy";

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const EMPTY: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

const reference = (attrs: Record<string, string>): JSONContent => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "memex-inline-reference", attrs }] },
  ],
});

/** A chat in the mobile app, and what that app was told. */
async function setup(
  options?: Parameters<typeof setupChatStreamLifecycleTest>[0],
) {
  const reports: boolean[] = [];
  const bridge = {
    postMessage: (message: string) => {
      const parsed = JSON.parse(message) as {
        type: string;
        hasUnsavedInput: boolean;
      };
      if (parsed.type === MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE) {
        reports.push(parsed.hasUnsavedInput);
      }
    },
  };
  Object.assign(window, { ReactNativeWebView: bridge });
  onTestFinished(() => {
    Reflect.deleteProperty(window, "ReactNativeWebView");
  });
  const test = await setupChatStreamLifecycleTest(options);
  onTestFinished(test.dispose);
  const type = (content: JSONContent) =>
    test.logic.handleMessageContentChanged(
      String(test.logic.state.messages.at(-1)?.id),
      content,
    );
  return {
    ...test,
    type,
    reports,
    isRefreshBlocked: () => reports.at(-1) ?? false,
  };
}

/** Types a message and sends it. The server has not started its run yet. */
async function sendAndHoldStart() {
  const test = await setup({ deferPrepareReferences: true });
  const text = doc("unsent");
  const editor = { getEditorJSONState: () => text, setContent: () => {} };
  // The send uses only these editor methods.
  test.globalLogic.registerEditor(
    test.logic.getEditorCacheId("1"),
    editor as unknown as MemexEditorRef,
  );
  test.type(text);
  const sending = test.logic.sendMessage(1, {
    bypassAuthGate: true,
    bypassClientActionGate: true,
  });
  const preparation = await test.pendingPreparations.next();
  return { ...test, sending, preparation };
}

it("blocks a mobile refresh only while the draft has text", async () => {
  const { type, isRefreshBlocked } = await setup();
  expect(isRefreshBlocked()).toBe(false);
  type(doc("unsent"));
  expect(isRefreshBlocked()).toBe(true);
  type(EMPTY);
  expect(isRefreshBlocked()).toBe(false);
});

it("blocks the refresh for each reference except the open page", async () => {
  const { globalLogic, type, isRefreshBlocked } = await setup();
  globalLogic.addContentEntitiesToCache([VIDEO]);
  globalLogic.setCurrentContentEntity(VIDEO.id);
  type(reference({ contentId: VIDEO.id }));
  expect(isRefreshBlocked()).toBe(false);
  type(reference({ contentId: "chosen" }));
  expect(isRefreshBlocked()).toBe(true);
  type(EMPTY);
  expect(isRefreshBlocked()).toBe(false);
  type(reference({ contentId: VIDEO.id, tagId: "chosen-tag" }));
  expect(isRefreshBlocked()).toBe(true);
  // A search in the open page adds the passage that was chosen.
  type(reference({ contentId: VIDEO.id, searchChunkContext: "{}" }));
  expect(isRefreshBlocked()).toBe(true);
});

it("blocks the refresh until the server has started the run", async () => {
  const test = await sendAndHoldStart();
  expect(test.logic.state.messages.at(-1)?.content).toEqual({
    type: "doc",
    content: [],
  });
  // A refresh that waits runs at the first report of "false".
  expect(test.reports).toEqual([true]);

  test.preparation.resolve(test.defaultPreparationOutput);
  const stream = await test.streams.next();
  expect(test.reports).toEqual([true, false]);
  stream.push(makeCompletedExecutionEvent(stream.executionId, 1, "Done"));
  stream.complete();
  await test.sending;
  expect(test.reports).toEqual([true, false]);
});

it("blocks the refresh for a message that is still being sent in a chat that was left", async () => {
  const test = await sendAndHoldStart();
  await test.logic.createNewThread();
  expect(test.reports).toEqual([true]);

  test.preparation.resolve(test.defaultPreparationOutput);
  await test.sending;
  expect(test.startRequests).toHaveLength(1);
  expect(test.reports).toEqual([true, false]);
});

it("blocks the refresh for the text that a failed send puts back", async () => {
  const test = await sendAndHoldStart();
  test.preparation.reject(new Error("The page cannot be read"));
  await test.sending;
  // The text is in the composer again, and no report let a refresh in between.
  expect(test.logic.state.messages.at(-1)?.content).toEqual(doc("unsent"));
  expect(test.reports).toEqual([true]);
  test.type(EMPTY);
  expect(test.reports).toEqual([true, false]);
});

it("blocks the refresh while a queued message becomes the next turn", async () => {
  const test = await setup({ deferPrepareReferences: true });
  test.globalLogic.acceptAuthenticatedUser({
    ...DEMO_USER,
    entitlements: { createdAt: 0, updatedAt: 0, status: "active" },
  });
  void test.sendSteveJobsPrompt(1);
  (await test.pendingPreparations.next()).resolve(
    test.defaultPreparationOutput,
  );
  const stream = await test.streams.next();
  const draftId = Number(test.logic.state.messages.at(-1)?.id);
  let content = doc("next question");
  const editor = {
    getEditorJSONState: () => content,
    setContent: (next: JSONContent) => {
      content = next;
    },
  };
  // The queue uses only these editor methods.
  test.globalLogic.registerEditor(
    test.logic.getEditorCacheId(String(draftId)),
    editor as unknown as MemexEditorRef,
  );
  test.reports.length = 0;
  test.logic.followUpQueue.sendFollowUpWhileRunning(draftId, true);
  expect(test.reports).toEqual([true]);

  stream.push(makeCompletedExecutionEvent(stream.executionId, 1, "Done"));
  stream.complete();
  const preparation = await test.pendingPreparations.next();
  expect(test.logic.state.queuedFollowUpMessages).toEqual([]);
  expect(test.reports).toEqual([true]);
  preparation.resolve(test.defaultPreparationOutput);
  await test.streams.next();
  expect(test.reports).toEqual([true, false]);
});

it("lets the refresh run after the chat closes, and reports again when it reopens", async () => {
  const { logic, type, isRefreshBlocked } = await setup();
  type(doc("unsent"));
  await logic.cleanup();
  expect(isRefreshBlocked()).toBe(false);
  await logic.initialize();
  expect(isRefreshBlocked()).toBe(true);
});

it("blocks the refresh while an edit of a sent message has changes", async () => {
  const { logic, isRefreshBlocked } = await setup();
  await logic.loadThread(STEVE_JOBS_D_CONFERENCE_LOCALHOST_THREAD_ID);
  const messageId = String(logic.state.messages[0].id);
  logic.setEditMode(messageId, "edit");
  expect(isRefreshBlocked()).toBe(false);
  logic.handleMessageContentChanged(messageId, doc("changed question"));
  expect(isRefreshBlocked()).toBe(true);
  logic.cancelMessageEdit(messageId);
  expect(isRefreshBlocked()).toBe(false);
});
