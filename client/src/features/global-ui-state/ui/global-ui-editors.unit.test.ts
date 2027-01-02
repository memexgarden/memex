// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorCommandRequest } from "@/features/dashboard/utils/editor-command-types";
import type { MemexEditorRef } from "@/features/editor/ui";
import {
  buildPageEntity,
  buildTestUser,
  setupGlobalUILogicTest,
} from "./test-fixtures/global-ui-harness";

afterEach(() => {
  vi.useRealTimers();
});

function buildEditor(
  options: {
    ready?: () => boolean;
    empty?: () => boolean;
    waitUntilReady?: () => Promise<void>;
  } = {},
): MemexEditorRef {
  return {
    isReady: options.ready ?? (() => true),
    isEmpty: options.empty ?? (() => true),
    waitUntilReady: options.waitUntilReady ?? (async () => {}),
  } as unknown as MemexEditorRef;
}

function buildCommand(
  overrides: Partial<EditorCommandRequest> = {},
): EditorCommandRequest {
  return {
    target: "notes",
    operations: [{ type: "clearContent" }],
    ...overrides,
  };
}

describe("global UI editors", () => {
  it("does not give the waiting text of an account to the next one", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    globalLogic.acceptAuthenticatedUser(buildTestUser({ id: "first" }));
    globalLogic.enqueuePendingEditorCommand("editor-1", buildCommand());
    globalLogic.acceptAuthenticatedUser(
      buildTestUser({ id: "another-account" }),
    );
    expect(globalLogic.getPendingEditorCommands("editor-1")).toEqual([]);
  });

  it("registers editors and tracks the active editor", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    const first = buildEditor();
    const second = buildEditor();

    globalLogic.registerEditor("editor-1", first);
    globalLogic.registerEditor("editor-2", second);
    expect(globalLogic.getEditor("editor-1")).toBe(first);
    expect(globalLogic.getEditor("missing")).toBeNull();
    expect(globalLogic.getActiveEditor()).toBeNull();

    globalLogic.setActiveEditorId("editor-2");
    expect(globalLogic.getActiveEditor()).toBe(second);
    expect(globalLogic.state).toMatchObject({
      activeEditorId: "editor-2",
      lastActiveEditorId: "editor-2",
    });

    globalLogic.setActiveEditorId(null);
    expect(globalLogic.getActiveEditor()).toBeNull();
    expect(globalLogic.state.activeEditorId).toBeUndefined();
    expect(globalLogic.state.lastActiveEditorId).toBe("editor-2");

    globalLogic.registerEditor("editor-1", null);
    expect(globalLogic.getEditor("editor-1")).toBeNull();
  });

  it("waits for an editor that registers later", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    const editor = buildEditor();

    const waiting = globalLogic.waitForEditor("late");
    globalLogic.registerEditor("late", editor);

    await expect(waiting).resolves.toBe(editor);
    await expect(globalLogic.waitForEditor("late")).resolves.toBe(editor);
  });

  it("times out when no editor registers", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    vi.useFakeTimers();

    const waiting = globalLogic.waitForEditor("missing", { timeoutMs: 1000 });
    vi.advanceTimersByTime(999);
    const settled = vi.fn();
    void waiting.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await expect(waiting).resolves.toBeNull();
  });

  it("holds a wait until the editor is ready and empty", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    let ready = false;
    let empty = false;
    let markReady: () => void = () => {};
    const readyPromise = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const editor = buildEditor({
      ready: () => ready,
      empty: () => empty,
      waitUntilReady: () => readyPromise,
    });
    globalLogic.registerEditor("editor-1", editor);
    const onResolved = vi.fn();

    const waiting = globalLogic
      .waitForEditor("editor-1", { requireReady: true, requireEmpty: true })
      .then(onResolved);
    ready = true;
    empty = true;
    markReady();
    await waiting;

    expect(onResolved).toHaveBeenCalledWith(editor);
  });

  it("answers an immediate wait only when the editor passes the requirements", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    vi.useFakeTimers();
    const editor = buildEditor({ empty: () => false });
    globalLogic.registerEditor("editor-1", editor);

    await expect(globalLogic.waitForEditor("editor-1")).resolves.toBe(editor);

    const waiting = globalLogic.waitForEditor("editor-1", {
      requireEmpty: true,
      timeoutMs: 50,
    });
    vi.advanceTimersByTime(50);
    await expect(waiting).resolves.toBeNull();
  });

  it("queues, reads and acknowledges pending editor commands", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    const page = buildPageEntity("page-1");

    expect(globalLogic.hasPendingEditorCommands("editor-1")).toBe(false);
    globalLogic.enqueuePendingEditorCommand("editor-1", buildCommand());
    globalLogic.enqueuePendingEditorCommand(
      "editor-1",
      buildCommand({ id: 10 }),
    );
    globalLogic.enqueuePendingEditorCommand(
      "editor-1",
      buildCommand({
        operations: [
          {
            type: "insertReference",
            contentEntityId: page.id,
            contentEntity: page,
          },
        ],
      }),
    );

    const pending = globalLogic.getPendingEditorCommands("editor-1");
    expect(pending.map((command) => command.id)).toEqual([1, 10, 11]);
    expect(globalLogic.hasPendingEditorCommands("editor-1")).toBe(true);
    expect(globalLogic.hasPendingEditorCommands("editor-2")).toBe(false);
    expect(globalLogic.state.contentEntities["page-1"]).toBeDefined();

    globalLogic.acknowledgePendingEditorCommands("editor-1", []);
    expect(globalLogic.getPendingEditorCommands("editor-1")).toHaveLength(3);

    globalLogic.acknowledgePendingEditorCommands("editor-1", [1, 11]);
    expect(
      globalLogic.getPendingEditorCommands("editor-1").map(({ id }) => id),
    ).toEqual([10]);

    globalLogic.acknowledgePendingEditorCommands("editor-1", [10]);
    expect(globalLogic.hasPendingEditorCommands("editor-1")).toBe(false);
  });

  it("runs only the last new chat that waits for its editor", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    for (const id of [1, 2]) {
      globalLogic.enqueuePendingEditorCommand(
        "agent-chat-1",
        buildCommand({ id, target: "agent-chat", routing: "new-draft" }),
      );
    }
    globalLogic.enqueuePendingEditorCommand(
      "agent-chat-1",
      buildCommand({ id: 3, target: "agent-chat" }),
    );

    expect(
      globalLogic.getPendingEditorCommands("agent-chat-1").map(({ id }) => id),
    ).toEqual([2, 3]);
  });

  it("gives a question that starts a chat to the chat, not to an editor", async () => {
    const { globalLogic } = await setupGlobalUILogicTest();
    const enqueue = (
      id: number,
      operations: EditorCommandRequest["operations"],
    ) =>
      globalLogic.enqueuePendingEditorCommand(
        "agent-chat-1",
        buildCommand({
          id,
          target: "agent-chat",
          routing: "new-draft",
          operations,
        }),
      );
    enqueue(1, [{ type: "clearContent" }]);
    enqueue(2, [{ type: "confirmEdit", options: { instantExecute: true } }]);
    const { agentChatEditor } = globalLogic;

    expect(globalLogic.getPendingEditorCommands("agent-chat-1")).toEqual([]);
    expect(agentChatEditor.getQueuedStart()?.id).toBe(2);
    enqueue(3, [{ type: "clearContent" }]);
    expect(agentChatEditor.getQueuedStart()).toBeUndefined();
  });
});
