import type {
  AgentRunEvent,
  AgentRunEventType,
} from "@app/common/features/agent-runs/types";
import {
  applyAgentRunEvent,
  createInitialAgentChatState,
  type AgentChatState,
} from "../../utils/agent-chat-state";

export const STARTED_AT = Date.parse("2026-12-22T09:00:00.000Z");

/** Applies the events of one run, one second apart. */
export function runState(
  events: [AgentRunEventType, Record<string, unknown>][],
): AgentChatState {
  return events
    .map(([eventType, payload], index): AgentRunEvent => ({
      id: `event-${index + 1}`,
      agentRunId: "run-1",
      userId: "user-1",
      eventIndex: index + 1,
      eventType,
      payload,
      createdAt: new Date(STARTED_AT + index * 1000).toISOString(),
    }))
    .reduce(applyAgentRunEvent, createInitialAgentChatState());
}

// The query and source are from the Codex web search and citation repair
// captures in the provider runtime's execution coordinator tests.
export const statusUrl =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/202";
export const query = "HTTP 202 Accepted current RFC definition section 15.3.3";
export const source = "202 Accepted - HTTP | MDN · developer.mozilla.org";

// The other pages come from testing/e2e/captures/web-pages-two-domains.json.
export const echidna = "Echidna - Wikipedia · en.wikipedia.org";
export const meter =
  "<meter> HTML meter element - HTML | MDN · developer.mozilla.org";
export function readEvent(
  labels: string[],
  ids?: string[],
): Parameters<typeof runState>[0][number] {
  return [
    "message_delta",
    {
      kind: "progress",
      activity: {
        kind: "action_started",
        title:
          labels.length > 1 ? `Reading ${labels.length} sources` : "Reading",
        detail: labels.join(" • "),
        sources: labels.map((label, index) => ({
          id: ids?.[index],
          label,
          host:
            label === echidna ? "en.wikipedia.org" : "developer.mozilla.org",
        })),
      },
    },
  ];
}

export function reads(...batches: string[][]) {
  return runState(batches.map((labels) => readEvent(labels)));
}

export function readByUrl(
  toolCallId: string,
  url: string,
): Parameters<typeof runState>[0][number] {
  return [
    "tool_call_started",
    {
      toolCallId,
      toolName: "mcp__memex__read",
      input: { path: "library.get_saved_content_by_url", input: { url } },
    },
  ];
}
