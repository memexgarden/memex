import type { JSONContent } from "@tiptap/core";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { expect, it, vi } from "vitest";
import { openChatEditor } from "@/features/core/tests/test-live-editor";
import { buildTestEntitlements } from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { PROVIDER_CONNECTION } from "./test-fixtures/ai-chat-stream-lifecycle-fixtures";
import { setupChatAccounts } from "./test-fixtures/ai-chat-accounts-app";

runOnTestServer();

const FOLLOW_UP = "And what does he say about the iPad?";
const text = (value: string): JSONContent => ({ type: "text", text: value });
const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});

/** A chat whose first reply runs, with one message in the queue. */
async function openChatWithQueuedMessage(queuedContent: JSONContent) {
  const app = await setupChatAccounts({
    entitlements: buildTestEntitlements(),
  });
  const { globalLogic, server } = app;
  // The preparation of each message logs how long it took.
  vi.spyOn(app.services.logger, "warn").mockReturnValue();
  const logic = await app.openChat();
  /** The composer of the page shows one editor for each draft. */
  const typeInDraft = async (typed: JSONContent) => {
    const draft = logic.state.messages.at(-1)!;
    const { editor } = await openChatEditor(app, {
      editorId: logic.getEditorCacheId(String(draft.id)),
    });
    editor.commands.setContent(typed);
    return { draft, editor };
  };
  const question = await typeInDraft(
    doc(text("What does Steve Jobs say first?")),
  );
  logic.composer.confirmMessage(question.draft, {
    index: 0,
    isLastMessage: true,
    debugAskAIEnabled: false,
  });
  await vi.waitFor(() => expect(server.runs).toHaveLength(1));
  await server.runs[0].write("He opens the interview.");
  await vi.waitFor(() =>
    expect(logic.state.activeRunSupportsSteering).toBe(true),
  );
  const followUp = await typeInDraft(queuedContent);
  logic.followUpQueue.sendFollowUpWhileRunning(followUp.draft.id, true);
  expect(followUp.editor.isEmpty).toBe(true);
  const queue = () =>
    logic.state.queuedFollowUpMessages.map(({ preview }) => preview);
  expect(queue()).toEqual([FOLLOW_UP]);
  return {
    ...app,
    logic,
    queue,
    endReply: () => server.runs[0].complete("He opens the interview."),
  };
}

it("keeps a queued message when the plan ended before its turn", async () => {
  const { globalLogic, logic, queue, endReply, server } =
    await openChatWithQueuedMessage(doc(text(FOLLOW_UP)));
  globalLogic.acceptAuthenticatedUser({
    ...globalLogic.state.user!,
    entitlements: undefined,
  });

  await endReply();
  await vi.waitFor(() =>
    expect(globalLogic.fullScreenOverlayStore.getSnapshot()).not.toBeNull(),
  );

  expect(logic.state.isStreaming).toBe(false);
  expect(server.runs).toHaveLength(1);
  expect(queue()).toEqual([FOLLOW_UP]);
}, 30_000);

it("keeps a queued message when its page cannot be read", async () => {
  const page = {
    id: "http-206",
    type: "web",
    title: "206 Partial Content",
    unsaved: true,
    metadata: {
      url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/206",
    },
  } as unknown as ContentEntity;
  const { globalLogic, logic, queue, endReply, server } =
    await openChatWithQueuedMessage(
      doc(text(FOLLOW_UP), {
        type: "memex-inline-reference",
        attrs: { contentId: page.id },
      }),
    );
  globalLogic.addContentEntitiesToCache([page]);

  await endReply();
  await vi.waitFor(() => expect(logic.state.sendMessageError).not.toBeNull());

  expect(server.runs).toHaveLength(1);
  expect(queue()).toEqual([FOLLOW_UP]);
}, 30_000);

it("does not put a queued message into a chat that was opened later", async () => {
  const { bgModules, globalLogic, logic, queue, endReply, server } =
    await openChatWithQueuedMessage(doc(text(FOLLOW_UP)));
  // The account loses its connection, and the page has not read the list yet.
  server.answers.connections = { connections: [] };
  await bgModules.aiExecutions.deleteConnection(PROVIDER_CONNECTION.id);
  // The page reads its settings after the change; the next load starts again.
  await bgModules.settings.refreshSettings();
  await globalLogic.plugins.settings.loadSettings();
  const connectionsRead = server.holdNext("connections");

  await endReply();
  await connectionsRead.reached;
  await logic.createNewThread();
  connectionsRead.release();
  await vi.waitFor(() =>
    expect(globalLogic.fullScreenOverlayStore.getSnapshot()?.type).toBe(
      "ai-subscription-setup",
    ),
  );
  await vi.waitFor(() => expect(logic.state.messages).toHaveLength(1));

  expect(queue()).toEqual([]);
}, 30_000);
