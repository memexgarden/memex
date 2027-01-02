// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  ASK_INSTANT_EXECUTE_FALLBACK_PROMPT,
  type EditorCommandRequest,
} from "@/features/dashboard/types";
import type { MemexEditorRef } from "@/features/editor/types";
import type { AIChatLogic } from "./ai-chat-logic";
import { buildAgentChatTimelineRows } from "./agent-chat-timeline-rows";
import { useAgentChatViewModel } from "./agent-chat-view-model";
import { extractPlainTextFromEditorNode } from "./chat-message-helpers";
import { setupChatStreamLifecycleTest } from "./test-fixtures/ai-chat-stream-lifecycle-harness";
import { steveJobsDConferenceLocalhostYoutubeEntity as VIDEO } from "./test-fixtures/steve-jobs-d-conference-localhost-copy";

const PROMPT = "List the key points";

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** What the button of a page queues before the prompt is known. */
const question: EditorCommandRequest = {
  target: "agent-chat",
  routing: "new-draft",
  needsDefaultPrompt: true,
  operations: [
    {
      type: "setDocumentContent",
      content: {
        type: "doc",
        content: [{ type: "memex-reference", attrs: { contentId: VIDEO.id } }],
      },
    },
    { type: "confirmEdit", options: { instantExecute: true } },
  ],
};

type SetupOptions = NonNullable<
  Parameters<typeof setupChatStreamLifecycleTest>[0]
>;
type GlobalLogic = Parameters<NonNullable<SetupOptions["beforeOpen"]>>[0];

const ask = (globalLogic: GlobalLogic, request = question) =>
  globalLogic.enqueuePendingEditorCommand("agent-chat-1", request);

const textOf = (content: JSONContent) =>
  extractPlainTextFromEditorNode(content).trim();

/** What the chat shows for its state in the sidebar. */
function readFrame(logic: AIChatLogic) {
  const { state } = logic;
  const viewSource = logic.getViewSource({
    state,
    storedAiChatSettings: undefined,
    userEntitlements: undefined,
  });
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- it calls no React hooks
  const viewModel = useAgentChatViewModel({
    props: {
      displayContext: "sidebar",
      isUnifiedSurface: true,
      renderTopLevelComposerExternally: true,
      renderUnifiedSurface: () => null,
    } as Parameters<typeof useAgentChatViewModel>[0]["props"],
    state,
    logic,
    viewSource,
  });
  return {
    rows: buildAgentChatTimelineRows({ state, logic, viewSource, viewModel }),
    composer:
      viewModel.activeDraftMessage &&
      `${logic.getEditorCacheId(String(viewModel.activeDraftMessage.id))}:${state.draftEditorGeneration}`,
    composerText: textOf(viewModel.activeDraftMessage?.content ?? {}),
    isComposerAtTop: viewModel.shouldExternalizeActiveDraft,
    hasTemplates: viewModel.shouldRenderPromptTemplates,
    isWorking: viewModel.isStreamingMessage,
  };
}

/**
 * Opens a chat for a queued question and records every state that it shows.
 * The page knows the prompt, unless the test gives its read.
 */
async function openWithQuestion(options: SetupOptions = {}) {
  const frames: ReturnType<typeof readFrame>[] = [];
  const test = await setupChatStreamLifecycleTest({
    ...(options.getDefaultPromptText
      ? {}
      : { defaultPrompt: { text: PROMPT } }),
    beforeOpen: (globalLogic) => ask(globalLogic),
    ...options,
    onFirstState: (logic) => {
      frames.push(readFrame(logic));
      logic.subscribe(() => frames.push(readFrame(logic)));
      options.onFirstState?.(logic);
    },
  });
  onTestFinished(test.dispose);
  return { ...test, frames };
}

function typeInto(
  { logic, globalLogic }: Awaited<ReturnType<typeof openWithQuestion>>,
  text: string,
) {
  const id = String(logic.state.messages.at(-1)?.id);
  let content = doc(text);
  globalLogic.registerEditor(logic.getEditorCacheId(id), {
    getEditorJSONState: () => content,
    setContent: (next: JSONContent) => {
      content = next;
    },
    focusEndWithoutHostScroll: () => {},
    // The Logic uses only these editor methods here.
  } as unknown as MemexEditorRef);
  logic.handleMessageContentChanged(id, content);
}

/** Sends the text of the composer. */
function sendDraft(
  test: Awaited<ReturnType<typeof openWithQuestion>>,
  text: string,
) {
  typeInto(test, text);
  const index = test.logic.state.messages.length - 1;
  test.logic.composer.confirmMessage(test.logic.state.messages[index], {
    index,
    isLastMessage: true,
    debugAskAIEnabled: false,
  });
}

/** Opens a chat whose question waits for the check of the AI provider. */
async function openWithSetupCheck() {
  const uiCapabilities = createAppUICapabilities();
  type Check =
    typeof uiCapabilities.aiRuntime.checkAISubscriptionSetupIfMissing;
  type Answer = Awaited<ReturnType<Check>>;
  const check = Promise.withResolvers<Answer>();
  const checkSetup = vi.fn<Check>(() => check.promise);
  const test = await openWithQuestion({
    initialInputs: {
      uiCapabilities: {
        ...uiCapabilities,
        aiRuntime: {
          ...uiCapabilities.aiRuntime,
          checkAISubscriptionSetupIfMissing: checkSetup,
        },
      },
    },
  });
  await vi.waitFor(() => expect(checkSetup).toHaveBeenCalledOnce());
  return {
    ...test,
    answer: check.resolve,
    settle: () => new Promise((resolve) => setTimeout(resolve, 20)),
  };
}

const expectQuestionAboveEmptyComposer = (
  frame: ReturnType<typeof readFrame>,
) => {
  expect(frame.rows.map(({ role }) => role)).toEqual(["user", "assistant"]);
  expect(JSON.stringify(frame.rows[0].content)).toContain(VIDEO.id);
  expect(textOf(frame.rows[0].content)).toBe(PROMPT);
  expectEmptyComposerBelow(frame);
};

const expectEmptyComposerBelow = (frame: ReturnType<typeof readFrame>) =>
  expect(frame).toMatchObject({
    composer: "agent-chat-3:0",
    composerText: "",
    isComposerAtTop: false,
    hasTemplates: false,
    isWorking: true,
  });

describe("a question that starts the chat", () => {
  it("shows the reference and the prompt of the person in the first state", async () => {
    const getDefaultPromptText = vi.fn(async () => "An older prompt");
    const { frames } = await openWithQuestion({
      getDefaultPromptText,
      defaultPrompt: { text: PROMPT },
    });

    expect(frames.length).toBeGreaterThan(1);
    frames.forEach(expectQuestionAboveEmptyComposer);
    expect(getDefaultPromptText).not.toHaveBeenCalled();
  });

  it("asks with a general prompt at once when the person has none", async () => {
    const { frames } = await openWithQuestion({ defaultPrompt: { text: "" } });

    for (const { rows } of frames) {
      expect(textOf(rows[0].content)).toBe(ASK_INSTANT_EXECUTE_FALLBACK_PROMPT);
    }
  });

  it("shows only the composer until an unknown prompt is read", async () => {
    const prompt = Promise.withResolvers<string>();
    const { frames, startRequests, pendingStarts } = await openWithQuestion({
      getDefaultPromptText: () => prompt.promise,
      defaultPrompt: { userId: "earlier-account", text: "Of somebody else" },
    });

    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) {
      expect(frame.rows).toEqual([]);
      expectEmptyComposerBelow(frame);
    }
    expect(startRequests).toEqual([]);
    frames.length = 0;
    prompt.resolve(PROMPT);
    await pendingStarts.next();
    expect(frames.length).toBeGreaterThan(0);
    frames.forEach(expectQuestionAboveEmptyComposer);
  });

  it("keeps the same composer from the first state until the answer streams", async () => {
    const test = await openWithQuestion();
    await test.pendingStarts.next();
    await vi.waitFor(() => expect(test.logic.state.isStreaming).toBe(true));

    test.frames.forEach(expectQuestionAboveEmptyComposer);
    expect(test.startRequests).toHaveLength(1);
    expect(textOf(test.logic.state.messages[0].content)).toBe(PROMPT);
    expect(test.globalLogic.agentChatEditor.getQueuedStart()).toBeUndefined();
  });

  it("starts from a chat that is open and empty", async () => {
    const test = await openWithQuestion({ beforeOpen: () => {} });
    expect(readFrame(test.logic)).toMatchObject({ isComposerAtTop: true });
    test.frames.length = 0;

    ask(test.globalLogic);
    test.globalLogic.agentChatEditor.startQueuedQuestion();

    await test.pendingStarts.next();
    test.frames.forEach(expectQuestionAboveEmptyComposer);
  });

  it("starts again in the new chat that takes the place of the open one", async () => {
    const test = await openWithQuestion();
    await test.pendingStarts.next();

    ask(test.globalLogic);
    await test.globalLogic.events.emit({
      type: "newAgentChatSession",
      skipConfirmation: true,
    });

    await test.pendingStarts.next();
    expect(test.startRequests).toHaveLength(2);
    expect(readFrame(test.logic)).toMatchObject({
      composer: "agent-chat-3:1",
      isWorking: true,
    });
  });

  it("keeps text that the person types meanwhile, and does not send it", async () => {
    const prompts = Promise.withResolvers<string>();
    const test = await openWithQuestion({
      getDefaultPromptText: () => prompts.promise,
    });
    typeInto(test, "And who is speaking?");
    prompts.resolve(PROMPT);

    await test.pendingStarts.next();
    await vi.waitFor(() => expect(test.logic.state.isStreaming).toBe(true));
    expect(textOf(test.logic.state.messages[0].content)).toBe(PROMPT);
    expect(readFrame(test.logic)).toMatchObject({
      composer: "agent-chat-3:0",
      composerText: "And who is speaking?",
    });
    expect(JSON.stringify(test.startRequests)).not.toContain("who is speaking");
  });

  it("queues a message that the person sends before the question is sent", async () => {
    const prompts = Promise.withResolvers<string>();
    const test = await openWithQuestion({
      getDefaultPromptText: () => prompts.promise,
    });
    sendDraft(test, "Then translate it");

    expect(
      test.logic.state.queuedFollowUpMessages.map(({ prompt }) => prompt),
    ).toEqual(["Then translate it"]);
    expect(readFrame(test.logic).composerText).toBe("");
    prompts.resolve(PROMPT);
    await test.pendingStarts.next();
    expect(test.startRequests).toHaveLength(1);
  });

  it("asks with a general prompt when the prompts cannot load", async () => {
    const test = await openWithQuestion({
      getDefaultPromptText: () => Promise.reject(new Error("no storage")),
    });
    await test.pendingStarts.next();
    expect(textOf(test.logic.state.messages[0].content)).toBe(
      ASK_INSTANT_EXECUTE_FALLBACK_PROMPT,
    );
  });

  it("puts the question before the typed text when no AI provider is connected", async () => {
    const test = await openWithSetupCheck();
    typeInto(test, "And who is speaking?");
    test.answer({ status: "setup-shown" });

    await vi.waitFor(() => expect(test.logic.state.instantStart).toBeNull());
    expect(readFrame(test.logic)).toMatchObject({
      rows: [],
      isComposerAtTop: true,
      isWorking: false,
    });
    const { composerText } = readFrame(test.logic);
    expect(composerText).toMatch(
      new RegExp(`${PROMPT}[^]*And who is speaking\\?`),
    );
    expect(test.startRequests).toEqual([]);
    expect(test.globalLogic.agentChatEditor.getQueuedStart()).toBeUndefined();
  });

  const leaves = [
    { name: "closes the sidebar", event: { type: "sidebarClose" } as const },
    {
      name: "opens the notes",
      event: { type: "sidebarOpen", route: "notes" } as const,
    },
  ];

  it.each(leaves)(
    "still asks once when the person $name before the prompt loads",
    async ({ event }) => {
      const prompts = Promise.withResolvers<string>();
      const test = await openWithQuestion({
        getDefaultPromptText: () => prompts.promise,
      });

      await test.globalLogic.events.emit(event);
      prompts.resolve(PROMPT);

      await test.pendingStarts.next();
      await test.globalLogic.events.emit({
        type: "sidebarOpen",
        route: "agent-chat",
      });
      expectQuestionAboveEmptyComposer(readFrame(test.logic));
      expect(test.startRequests).toHaveLength(1);
    },
  );

  it.each(leaves)(
    "keeps the question, the follow-up and the typed text when the person $name before the send",
    async ({ event }) => {
      const test = await openWithSetupCheck();
      sendDraft(test, "Then translate it");
      typeInto(test, "And who is speaking?");

      await test.globalLogic.events.emit(event);
      test.answer({ status: "connected" });

      await test.pendingStarts.next();
      const frame = readFrame(test.logic);
      expect(frame.rows.map(({ role }) => role)).toEqual(["user", "assistant"]);
      expect(textOf(frame.rows[0].content)).toBe(PROMPT);
      expect(frame).toMatchObject({
        composerText: "And who is speaking?",
        isWorking: true,
      });
      expect(
        test.logic.state.queuedFollowUpMessages.map(({ prompt }) => prompt),
      ).toEqual(["Then translate it"]);
      expect(test.startRequests).toHaveLength(1);
      const { agentChatEditor } = test.globalLogic;
      expect(agentChatEditor.getQueuedStart()).toBeUndefined();
    },
  );

  it("still asks when the person adds a passage to the chat meanwhile", async () => {
    const test = await openWithSetupCheck();

    await test.globalLogic.events.emit({
      type: "sidebarOpen",
      route: "agent-chat",
      initEditor: { "memex-reference": { contentId: VIDEO.id } },
    });
    test.answer({ status: "connected" });

    await test.pendingStarts.next();
    expect(test.startRequests).toHaveLength(1);
  });

  it("does not send the question into the chat that takes its place", async () => {
    const test = await openWithSetupCheck();

    await test.globalLogic.events.emit({
      type: "newAgentChatSession",
      skipConfirmation: true,
    });
    typeInto(test, "Something else");
    test.answer({ status: "connected" });
    await test.settle();

    expect(test.startRequests).toEqual([]);
    expect(readFrame(test.logic)).toMatchObject({
      rows: [],
      composer: "agent-chat-1:1",
      isWorking: false,
    });
  });

  it("keeps the change of a follow-up when the question cannot start", async () => {
    const test = await openWithSetupCheck();
    sendDraft(test, "Then translate it");
    typeInto(test, "And who is speaking?");
    const [followUp] = test.logic.state.queuedFollowUpMessages;
    test.logic.followUpQueue.beginQueuedFollowUpEdit(followUp.id);
    typeInto(test, "Then translate it to Dutch");

    test.answer({ status: "setup-shown" });

    await vi.waitFor(() => expect(test.logic.state.instantStart).toBeNull());
    expect(test.logic.state.editingQueuedFollowUpId).toBeNull();
    expect(readFrame(test.logic).composerText).toMatch(
      new RegExp(
        `${PROMPT}[^]*Then translate it to Dutch[^]*And who is speaking\\?$`,
      ),
    );
  });

  it("asks when the chat opens again after it closed too early", async () => {
    const prompts = Promise.withResolvers<string>();
    const test = await openWithQuestion({
      getDefaultPromptText: () => prompts.promise,
    });

    await test.logic.cleanup();
    expect(test.globalLogic.agentChatEditor.getQueuedStart()).toBeDefined();
    prompts.resolve(PROMPT);
    await test.logic.initialize();

    await test.pendingStarts.next();
    expect(test.startRequests).toHaveLength(1);
  });

  it("drops the question when its account leaves", async () => {
    const prompts = Promise.withResolvers<string>();
    const test = await openWithQuestion({
      getDefaultPromptText: () => prompts.promise,
    });

    test.globalLogic.setCurrentUser(null);
    prompts.resolve(PROMPT);

    await vi.waitFor(() => expect(test.logic.state.instantStart).toBeNull());
    expect(JSON.stringify(test.logic.state.messages)).not.toContain(VIDEO.id);
    expect(test.startRequests).toEqual([]);
  });
});
