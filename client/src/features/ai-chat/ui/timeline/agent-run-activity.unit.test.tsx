// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentChatState } from "../../utils/agent-chat-state";
import {
  STARTED_AT,
  echidna,
  meter,
  query,
  source,
  statusUrl,
  readByUrl,
  readEvent,
  reads,
  runState,
} from "../test-fixtures/agent-activity-events";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { lazyMarkdownContent } from "@/features/core/live/ui/lazy-ui-modules";
import { AgentRunActivity } from "./agent-run-activity";

// The chat view loads the markdown text with itself.
beforeAll(async () => {
  await lazyMarkdownContent.load();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderActivity(
  agentChat: AgentChatState,
  options: {
    isStreaming?: boolean;
    nowMs?: number;
    hasAnswerText?: boolean;
  } = {},
) {
  const runtime = {
    services: { runtimeConfig: createAppRuntimeConfig() },
    bgModules: {},
  } as ExtUIContextType;
  const view = (
    chat: AgentChatState,
    hasAnswerText = options.hasAnswerText ?? false,
  ) => (
    <ExtUIContext.Provider value={runtime}>
      <AgentRunActivity
        agentChat={chat}
        activityNowMs={options.nowMs ?? STARTED_AT}
        isStreaming={options.isStreaming ?? false}
        hasAnswerText={hasAnswerText}
        isHistoryExpanded
        expandedSectionIds={{ "event-1": true }}
        optimisticReadContentIds={[]}
        isTranscribingPostVideo={false}
        approvalActionSelections={{}}
        decidingApprovalIds={{}}
        onApprove={() => {}}
        onReject={() => {}}
        onToggleAction={() => {}}
        onToggleHistory={() => {}}
        onToggleSection={() => {}}
      />
    </ExtUIContext.Provider>
  );
  const { rerender } = renderInApp(view(agentChat));
  const activity = screen.getByTestId("agent-chat-activity");
  return {
    update: (chat: AgentChatState, hasAnswerText?: boolean) =>
      rerender(view(chat, hasAnswerText)),
    text: activity.textContent,
    stages: [...activity.querySelectorAll("[aria-label]")].map((element) =>
      element.getAttribute("aria-label"),
    ),
  };
}

describe("AgentRunActivity", () => {
  it("shows a nested Memex query while the library search runs", () => {
    renderActivity(
      runState([
        [
          "tool_call_started",
          {
            toolCallId: "a",
            toolName: "read",
            input: {
              server: "memex",
              tool: "read",
              arguments: {
                path: "library.multi_search",
                input: { queries: [{ query }, "HTTP Semantics"] },
              },
            },
          },
        ],
      ]),
      { isStreaming: true },
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Searching your library for");
    expect(status.textContent).toContain(`“${query}”, “HTTP Semantics”`);
    expect(status.textContent).not.toContain("library.multi_search");
  });

  it("returns to the other live search when the most recent one finishes", () => {
    renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "a", toolName: "WebSearch", input: { query } },
        ],
        [
          "tool_call_started",
          {
            toolCallId: "b",
            toolName: "WebSearch",
            input: { query: "HTTP Semantics" },
          },
        ],
        ["tool_call_completed", { toolCallId: "b" }],
      ]),
      { isStreaming: true },
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Searching the web for");
    expect(status.textContent).toContain(query);
  });

  it("keeps the query through generic progress and search completion", () => {
    const events: Parameters<typeof runState>[0] = [
      [
        "tool_call_started",
        { toolCallId: "a", toolName: "WebSearch", input: { query } },
      ],
      [
        "message_delta",
        {
          kind: "progress",
          activity: { kind: "action_started", title: "Tool running" },
        },
      ],
    ];
    const { update } = renderActivity(runState(events), { isStreaming: true });
    expect(screen.getByRole("status").textContent).toContain(query);
    events.push(["tool_call_completed", { toolCallId: "a" }]);
    update(runState(events));
    expect(screen.getByRole("status").textContent).toContain(
      "Searched the web for",
    );
    expect(screen.getByRole("status").textContent).toContain(query);
  });

  it("shows provider commentary after a completed search", () => {
    renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "a", toolName: "WebSearch", input: { query } },
        ],
        ["tool_call_completed", { toolCallId: "a" }],
        [
          "message_delta",
          {
            kind: "progress",
            activity: {
              kind: "action_started",
              title: "Thinking",
              detail: "Reading the page",
            },
          },
        ],
      ]),
      { isStreaming: true },
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Reading the page",
    );
  });

  it("shows a web query even when it arrives with the result", () => {
    renderActivity(
      runState([
        ["tool_call_started", { toolCallId: "a", toolName: "webSearch" }],
        ["tool_call_completed", { toolCallId: "a", output: { query } }],
      ]),
      { isStreaming: true },
    );
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe(
      `Searched the web for “${query}”`,
    );
  });

  it("shows source names as they arrive, then keeps them only in history", () => {
    const state = runState([
      [
        "tool_call_started",
        {
          toolCallId: "a",
          toolName: "mcp__memex__read",
          input: {
            path: "library.inspect_contents",
            input: { contentIds: ["ad526a1c-ee74-5d56-919f-b321e4b692b5"] },
          },
        },
      ],
      [
        "message_delta",
        {
          kind: "progress",
          activity: {
            kind: "action_started",
            title: "Reading",
            detail: source,
            sources: [{ label: source, host: "developer.mozilla.org" }],
          },
        },
      ],
      ["tool_call_completed", { toolCallId: "a" }],
    ]);
    renderActivity(state, { isStreaming: true });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(source);
    expect(
      status.querySelector('[data-slot="avatar"]')?.nextSibling?.textContent,
    ).toBe(source);
    expect(screen.getByTestId("agent-chat-activity").textContent).not.toContain(
      "ad526a1c",
    );
    cleanup();
    const { text } = renderActivity(state, {
      isStreaming: true,
      hasAnswerText: true,
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(text).toContain(source);
    expect(
      screen.getByText(source).firstElementChild?.getAttribute("data-slot"),
    ).toBe("avatar");
  });

  async function elapse(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("updates a renamed page in place and gives an identically titled page its own turn", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderActivity(
      runState([
        readEvent([meter], ["a"]),
        readEvent([source, source, meter], ["a", "b", "c"]),
      ]),
      { isStreaming: true },
    );
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(meter);
  });

  it("keeps a second read on the same host when only one page gets a title", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderActivity(
      runState([
        readByUrl("a", statusUrl),
        readByUrl(
          "b",
          "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meter",
        ),
        readEvent([source]),
        readEvent([source]),
        ["tool_call_completed", { toolCallId: "a" }],
      ]),
      { isStreaming: true },
    );
    const label = () =>
      screen.getByRole("status").querySelector('[data-slot="avatar"]')
        ?.nextSibling?.textContent;
    const first = label();
    await elapse(1500);
    expect([first, label()].sort()).toEqual(
      [source, "developer.mozilla.org"].sort(),
    );
  });

  it("replaces repeated domain-only reads with one title and keeps other pages on that domain", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderActivity(
      runState([
        readByUrl("a", statusUrl),
        readEvent([source]),
        ["tool_call_completed", { toolCallId: "a" }],
        readEvent([meter]),
        readByUrl("repeat", statusUrl),
        readEvent([source]),
        ["tool_call_completed", { toolCallId: "repeat" }],
      ]),
      { isStreaming: true },
    );
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(meter);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(source);
  });

  it("cycles one source at a time and prioritizes new arrivals without cutting a turn short", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { update } = renderActivity(reads([source, echidna]), {
      isStreaming: true,
    });
    const status = () => screen.getByRole("status").textContent;
    expect(status()).toContain(source);
    expect(status()).not.toContain(echidna);
    await elapse(1499);
    expect(status()).toContain(source);
    await elapse(1);
    expect(status()).toContain(echidna);
    await elapse(500);
    const more = reads([source, echidna], [source, meter]);
    update(more);
    await elapse(999);
    expect(status()).toContain(echidna);
    await elapse(1);
    expect(status()).toContain(meter);
    await elapse(1500);
    expect(status()).toContain(source);
    await elapse(1500);
    expect(status()).toContain(echidna);
    update(more, true);
    await elapse(1500);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("agent-chat-activity").textContent).toContain(
      meter,
    );
  });

  it("holds the first read across a burst of separate updates, then shows every queued page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { update } = renderActivity(reads([source]), { isStreaming: true });
    await elapse(250);
    update(reads([source], [echidna]));
    await elapse(250);
    update(reads([source], [echidna], [meter]));
    await elapse(999);
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1);
    expect(screen.getByRole("status").textContent).toContain(echidna);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(meter);
  });

  it("keeps cycling across provider commentary and generic progress until a real step arrives", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const steps: Parameters<typeof runState>[0] = [
      readEvent([source, echidna]),
    ];
    const { update } = renderActivity(runState(steps), { isStreaming: true });
    // Commentary capture from execution-coordinator-answers.test.ts.
    steps.push([
      "message_delta",
      {
        kind: "progress",
        activity: {
          kind: "action_started",
          title: "Thinking",
          detail: "Reading the page",
        },
      },
    ]);
    update(runState(steps));
    await elapse(1499);
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1);
    expect(screen.getByRole("status").textContent).toContain(echidna);
    steps.push([
      "message_delta",
      {
        kind: "progress",
        activity: {
          kind: "action_started",
          title: "Tool running",
        },
      },
    ]);
    update(runState(steps));
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(echidna);
    expect(screen.getByTestId("agent-chat-activity").textContent).toContain(
      "Reading the page",
    );
  });

  it("holds the corrected title until the original turn ends, then switches to the new search", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const steps: Parameters<typeof runState>[0] = [
      readEvent([meter, echidna], ["a", "b"]),
    ];
    const { update } = renderActivity(runState(steps), { isStreaming: true });
    await elapse(250);
    steps.push(readEvent([source], ["a"]));
    update(runState(steps));
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(250);
    steps.push([
      "tool_call_started",
      { toolName: "WebSearch", toolCallId: "a", input: { query } },
    ]);
    update(runState(steps));
    await elapse(999);
    expect(screen.getByRole("status").textContent).toContain(source);
    await elapse(1);
    expect(screen.getByRole("status").textContent).toContain(query);
    steps.push(
      ["tool_call_completed", { toolCallId: "a" }],
      readEvent([meter]),
    );
    update(runState(steps));
    expect(screen.getByRole("status").textContent).toContain(meter);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(meter);
  });

  it("keeps rotating if a fast search returns the visible source again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const steps: Parameters<typeof runState>[0] = [readEvent([source])];
    const { update } = renderActivity(runState(steps), { isStreaming: true });
    await elapse(500);
    steps.push([
      "tool_call_started",
      { toolName: "WebSearch", toolCallId: "a", input: { query } },
    ]);
    update(runState(steps));
    steps.push(
      ["tool_call_completed", { toolCallId: "a" }],
      readEvent([source, meter]),
    );
    update(runState(steps));
    await elapse(1000);
    expect(screen.getByRole("status").textContent).toContain(meter);
    await elapse(1500);
    expect(screen.getByRole("status").textContent).toContain(source);
  });

  it("keeps a circular placeholder before a source with no known site", () => {
    renderActivity(
      runState([
        [
          "tool_call_started",
          {
            toolCallId: "a",
            toolName: "web_fetch",
            input: { title: "202 Accepted - HTTP | MDN" },
          },
        ],
      ]),
      { isStreaming: true },
    );
    const label = screen.getByText("202 Accepted - HTTP | MDN");
    expect(
      label.firstElementChild?.querySelector('[data-slot="skeleton"]'),
    ).toBeTruthy();
    expect(label.querySelector("img")).toBeNull();
  });

  it("hides unfinished activity when streaming stops", () => {
    const { stages } = renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "done", toolName: "WebSearch", input: { query } },
        ],
        ["tool_call_completed", { toolCallId: "done" }],
        [
          "tool_call_started",
          { toolCallId: "a", toolName: "WebSearch", input: { query } },
        ],
        ["error", { message: "Response stopped" }],
      ]),
    );
    expect(stages).toEqual([`Searched the web for, “${query}”: Done`]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    ["mcp__memex__read", "tags.search", "Search Tags"],
    // The provider's own file tool also takes a path.
    ["Read", "notes.txt", "Read"],
  ])("names a %s call with the path %s", (toolName, path, name) => {
    const { stages } = renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "call-1", toolName, input: { path, input: {} } },
        ],
        ["tool_call_completed", { toolCallId: "call-1" }],
      ]),
    );

    expect(stages).toEqual([expect.stringMatching(new RegExp(`^${name}`))]);
  });

  it("names a finished tool call after its action and shows two inputs", () => {
    const { stages } = renderActivity(
      runState([
        [
          "tool_call_started",
          {
            toolCallId: "call-1",
            toolName: "execute_action",
            actionTitle: "Execute action",
            input: {
              actionId: "tags.create_tag",
              input: {
                limit: 5,
                tagName: "  Machine   learning ",
                name: "ML",
              },
            },
          },
        ],
        ["tool_call_completed", { toolCallId: "call-1" }],
      ]),
    );

    expect(stages).toEqual([
      "Create Tag Tags, tags.create_tag · tagName: Machine learning · name: ML: Done",
    ]);
  });

  it("matches each result to its own call and shows a failure", () => {
    const { stages } = renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "a", toolName: "search", input: { query: "x" } },
        ],
        [
          "tool_call_started",
          {
            toolCallId: "b",
            toolName: "get_content_entities",
            input: { queries: ["one", "two", "three"] },
          },
        ],
        ["tool_call_completed", { toolCallId: "b", ok: false }],
        ["tool_call_completed", { toolCallId: "a" }],
      ]),
    );

    expect(stages).toEqual([
      "Search, search · query: x: Done",
      "Get Content Entities, get_content_entities · queries: one, two, …: Failed",
    ]);
  });

  it("shows the running tool call and the time since the run started", () => {
    const { stages, text } = renderActivity(
      runState([
        ["status", { status: "running" }],
        ["tool_call_started", { toolCallId: "a", toolName: "search" }],
      ]),
      { isStreaming: true, nowMs: STARTED_AT + 83_000 },
    );

    expect(stages).toEqual(["Search, search: Running"]);
    expect(text).toContain("Working for 1m 23s");
  });

  it("measures a finished run from its first to its completed event", () => {
    const { text } = renderActivity(
      runState([
        ["tool_call_started", { toolCallId: "a", toolName: "search" }],
        ["tool_call_completed", { toolCallId: "a" }],
        ["completed", {}],
      ]),
      { nowMs: STARTED_AT + 600_000 },
    );

    expect(text).toContain("Worked for 2s");
  });

  it("puts progress text under the tool call that had started by then", () => {
    const { text, stages } = renderActivity(
      runState([
        [
          "tool_call_started",
          { toolCallId: "a", toolName: "search", toolActivityVersion: 1 },
        ],
        ["tool_call_completed", { toolCallId: "a" }],
        [
          "tool_call_started",
          { toolCallId: "b", toolName: "read", toolActivityVersion: 3 },
        ],
        [
          "message_delta",
          { text: "Looked at 12 pages", toolActivityVersion: 2 },
        ],
        ["tool_call_completed", { toolCallId: "b" }],
      ]),
    );

    expect(stages).toEqual(["Search, search: Done", "Read, read: Done"]);
    // Only the first call is expanded, so its text shows.
    expect(text).toContain("Looked at 12 pages");
  });
});
