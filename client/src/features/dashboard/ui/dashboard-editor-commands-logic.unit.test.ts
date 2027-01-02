// @vitest-environment happy-dom
import { Effect } from "effect";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { buildVideoTimestampSelector } from "@/features/core/utils/video-timestamp-note";
import type { DetachedWindowAPI } from "happy-dom";
import { AgentChatEditorTarget } from "@/features/global-ui-state/ui/agent-chat-editor-target";
import type { EditorCommandRequest } from "../types";
import {
  DashboardEditorCommandsLogic,
  type DashboardEditorCommandsInputs,
} from "./dashboard-editor-commands-logic";

const EDITOR_ID = "agent-chat-1";

/** An AI chat editor that records its operations and can hold or refuse the content. */
async function setup(options?: {
  hasEditor?: boolean;
  openChat?: Parameters<AgentChatEditorTarget["setOpenChat"]>[0];
  acceptsContent?: boolean;
  holdContent?: Promise<void>;
  initialEventBatch?: DashboardEditorCommandsInputs["initialEventBatch"];
}) {
  const steps: string[] = [];
  let userId = "first-account";
  const pending: EditorCommandRequest[] = [];
  let takenCount = 0;
  const agentChat = new AgentChatEditorTarget(() => pending.slice(takenCount));
  if (options?.openChat) agentChat.setOpenChat(options.openChat);
  const logger = new MemoryLoggerService();
  const events = new EventEmitter<ExtUIEvent>();
  events.listen((event) => {
    steps.push(event.type);
    // The chat view does this when it starts the new chat.
    if (event.type === "newAgentChatSession") {
      agentChat.markUsedOnPage();
      takenCount = pending.length;
    }
  });
  const editor = {
    executeEditorCommand: async (request: EditorCommandRequest) => {
      const types = request.operations.map(({ type }) => type);
      steps.push(`run ${types.join("+")}`);
      if (types.includes("setDocumentContent")) {
        await options?.holdContent;
        return options?.acceptsContent ?? true;
      }
      return true;
    },
  };
  const inputs: DashboardEditorCommandsInputs = {
    resolveEditorId: () => EDITOR_ID,
    getEditor: () => (options?.hasEditor === false ? null : editor),
    agentChat,
    getUserId: () => userId,
    enqueuePendingEditorCommand: (_editorId, request) => {
      steps.push("queue");
      pending.push(request);
    },
    getCurrentContentEntityId: () => undefined,
    hasActiveAgentSession: () => false,
    isInitialRouteResolved: () => true,
    openAgentChatRoute: () => {
      steps.push("open agent-chat");
    },
    openSearchRoute: () => {
      steps.push("open search");
    },
    shouldBlockAgentChat: () => false,
    openNotesRoute: ({ contentEntityId }) => {
      steps.push(`open notes of ${contentEntityId}`);
    },
    events,
    initialEventBatch: options?.initialEventBatch,
    dashboardContext: "dashboard",
    initialFocusedColumn: "search",
    initialRouteThreadRequest: undefined,
    shouldStartActionBarOnly: false,
    hasResolvedInitialRoute: true,
  };
  const logic = new DashboardEditorCommandsLogic({
    services: { logger },
    initialInputs: inputs,
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const setUserId = (id: string) => {
    userId = id;
  };
  return { agentChat, logic, steps, pending, logger, setUserId };
}

const contentAndSend: EditorCommandRequest = {
  target: "agent-chat",
  operations: [
    { type: "setDocumentContent", content: { type: "doc", content: [] } },
    { type: "confirmEdit", options: { instantExecute: true } },
  ],
};

const { happyDOM } = window as typeof window & {
  happyDOM: DetachedWindowAPI;
};
const startUrl = window.location.href;
const VIDEO_URL = "https://www.youtube.com/watch?v=abcdefghijk";

const question: EditorCommandRequest = {
  ...contentAndSend,
  isAboutOpenPage: true,
  skipIfAgentThreadExists: true,
};

afterEach(() => {
  vi.useRealTimers();
  happyDOM.setURL(startUrl);
});

describe("a question about the open video while the chat is about the earlier one", () => {
  async function openNextVideo(
    openChat: Partial<Parameters<AgentChatEditorTarget["setOpenChat"]>[0]>,
  ) {
    const test = await setup({
      hasEditor: false,
      openChat: { findEditorId: () => "agent-chat-3", ...openChat },
    });
    happyDOM.setURL(VIDEO_URL);
    test.agentChat.leavePage();
    vi.useFakeTimers();
    return test;
  }

  it("starts a new chat once the background has the earlier question", async () => {
    let isSending = true;
    const { logic, steps, pending } = await openNextVideo({
      isSendingQuestion: () => isSending,
    });

    const asking = logic.executeDashboardEditorCommand(question);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(steps).toEqual(["open agent-chat"]);
    isSending = false;
    await vi.advanceTimersByTimeAsync(100);
    await asking;

    expect(pending).toMatchObject([
      { routing: "new-draft", operations: question.operations },
    ]);
    expect(steps.at(-1)).toBe("newAgentChatSession");
  });

  it("keeps an earlier question that does not reach the background", async () => {
    const { logic, steps, pending } = await openNextVideo({
      isSendingQuestion: () => true,
    });

    const asking = logic.executeDashboardEditorCommand(question);
    await vi.advanceTimersByTimeAsync(31_000);
    await asking;

    expect(pending).toEqual([]);
    expect(steps).toEqual(["open agent-chat", "showError"]);
  });

  it("asks only once when the person presses twice during the wait", async () => {
    let isSending = true;
    const { logic, steps, pending } = await openNextVideo({
      isSendingQuestion: () => isSending,
    });

    const asking = [1, 2].map(() =>
      logic.executeDashboardEditorCommand(question),
    );
    await vi.advanceTimersByTimeAsync(100);
    isSending = false;
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all(asking);

    expect(pending).toHaveLength(1);
    expect(steps.filter((step) => step === "newAgentChatSession")).toHaveLength(
      1,
    );
  });

  it("does not take the question to another account", async () => {
    let isSending = true;
    const { logic, pending, setUserId } = await openNextVideo({
      isSendingQuestion: () => isSending,
    });

    const asking = logic.executeDashboardEditorCommand(question);
    await vi.advanceTimersByTimeAsync(100);
    setUserId("another-account");
    isSending = false;
    await vi.advanceTimersByTimeAsync(100);
    await asking;

    expect(pending).toEqual([]);
  });

  it("does not start on a third video that the person opens during the wait", async () => {
    let isSending = true;
    const { logic, steps, pending } = await openNextVideo({
      isSendingQuestion: () => isSending,
    });

    const asking = logic.executeDashboardEditorCommand(question);
    await vi.advanceTimersByTimeAsync(100);
    happyDOM.setURL("https://www.youtube.com/watch?v=ccccccccccc");
    isSending = false;
    await vi.advanceTimersByTimeAsync(100);
    await asking;

    expect(pending).toEqual([]);
    expect(steps).toEqual(["open agent-chat"]);
  });

  it("leaves the chat as it is when the person keeps the unsent text", async () => {
    const { logic, steps, pending } = await openNextVideo({
      confirmNewChat: () => Effect.succeed(false),
    });

    await logic.executeDashboardEditorCommand(question);

    expect(pending).toEqual([]);
    expect(steps).toEqual(["open agent-chat"]);
  });

  it("shows the chat on YouTube Home, which has no video to ask about", async () => {
    const { logic, steps, pending } = await openNextVideo({});
    happyDOM.setURL("https://www.youtube.com/");

    await logic.executeDashboardEditorCommand({
      ...question,
      skipIfAgentThreadExists: false,
    });

    expect(pending).toHaveLength(1);
    expect(steps).not.toContain("newAgentChatSession");
  });
});

describe("a question while an earlier one waits for the chat to open", () => {
  const askAbout = (contentId: string): EditorCommandRequest => ({
    ...question,
    routing: "new-draft",
    operations: [
      {
        type: "setDocumentContent",
        content: {
          type: "doc",
          content: [{ type: "memex-reference", attrs: { contentId } }],
        },
      },
      { type: "confirmEdit", options: { instantExecute: true } },
    ],
  });

  it("asks once about the same page", async () => {
    const { logic, pending } = await setup({ hasEditor: false });
    pending.push(askAbout("first-page"));

    await logic.executeDashboardEditorCommand(askAbout("first-page"));

    expect(pending).toHaveLength(1);
  });

  it("asks about the page of now", async () => {
    const { logic, pending } = await setup({ hasEditor: false });
    pending.push(askAbout("first-page"));

    await logic.executeDashboardEditorCommand(askAbout("next-page"));

    // The queue of the app keeps only the last start.
    expect(pending.at(-1)).toMatchObject({
      operations: askAbout("next-page").operations,
    });
  });
});

describe("a question while the chat holds text that was not sent", () => {
  const ask = async (request: Partial<EditorCommandRequest>) => {
    const test = await setup({
      hasEditor: false,
      openChat: { findEditorId: () => EDITOR_ID, hasUnsentDraft: () => true },
    });
    await test.logic.executeDashboardEditorCommand({
      ...question,
      routing: "new-draft",
      ...request,
    });
    return test;
  };

  it("only shows the text when it opens the closed sidebar", async () => {
    const { pending, steps } = await ask({ showsUnsentDraft: true });

    expect(pending).toEqual([]);
    expect(steps).toEqual(["open agent-chat"]);
  });

  it("asks while the sidebar is open", async () => {
    const { pending } = await ask({});

    expect(pending).toHaveLength(1);
  });
});

describe("DashboardEditorCommandsLogic", () => {
  it("sets the content, then opens the route, then runs the other operations", async () => {
    const { logic, steps, logger } = await setup();

    await logic.executeDashboardEditorCommand(contentAndSend);

    expect(steps).toEqual([
      "run setDocumentContent",
      "open agent-chat",
      "run confirmEdit",
    ]);
    expect(logger.entries).toEqual([]);
  });

  it("runs no other operation when the editor refuses the content", async () => {
    const { logic, steps, logger } = await setup({ acceptsContent: false });

    await logic.executeDashboardEditorCommand(contentAndSend);

    expect(steps).toEqual(["run setDocumentContent"]);
    expect(logger.entries).toMatchObject([
      { level: "error", message: "Editor command timed out before execution" },
    ]);
  });

  it("finishes a command that started before the dashboard closed", async () => {
    let release = () => {};
    const holdContent = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { logic, steps } = await setup({ holdContent });

    const command = logic.executeDashboardEditorCommand(contentAndSend);
    await logic.cleanup();
    release();
    await command;

    expect(steps).toContain("run confirmEdit");
  });

  it("queues a new draft before it starts the new chat session", async () => {
    const { logic, steps, pending } = await setup();
    const request: EditorCommandRequest = {
      ...contentAndSend,
      routing: "new-draft",
    };

    await logic.executeDashboardEditorCommand(request);

    expect(steps).toEqual(["open agent-chat", "queue", "newAgentChatSession"]);
    expect(pending).toEqual([request]);
  });

  it("starts a new chat session for a new draft while a chat with messages is open", async () => {
    // The editor of the new draft is the id of the question that was sent.
    const { logic, steps } = await setup({
      hasEditor: false,
      openChat: { findEditorId: () => "agent-chat-3" },
    });

    await logic.executeDashboardEditorCommand({
      ...contentAndSend,
      routing: "new-draft",
    });

    expect(steps).toEqual(["open agent-chat", "queue", "newAgentChatSession"]);
  });

  it("queues a new draft without a session event when no editor is mounted", async () => {
    const { logic, steps } = await setup({ hasEditor: false });

    await logic.executeDashboardEditorCommand({
      ...contentAndSend,
      routing: "new-draft",
    });

    expect(steps).toEqual(["queue", "open agent-chat"]);
  });

  it.each([
    ["an open dashboard", false],
    ["a dashboard that opens", true],
  ])(
    "opens the notes of the post for a timestamp in %s when the page has no item",
    async (_name, isOpening) => {
      const request = {
        target: "notes" as const,
        contentEntityId: "timestamp",
        contentEntity: await buildVideoTimestampSelector({
          target: { id: "post", external_id: "11" },
          externalId: "11",
          startTime: 5,
          color: 1,
        }),
      };
      const event = {
        ...request,
        type: "dashboardMentionRequested",
      } as ExtUIEvent;
      const { logic, steps } = await setup({
        hasEditor: !isOpening,
        initialEventBatch: isOpening ? { id: 1, events: [event] } : undefined,
      });

      if (!isOpening) await logic.addMentionToDashboardEditor(request);

      expect(steps).toContain("open notes of post");
    },
  );
});
