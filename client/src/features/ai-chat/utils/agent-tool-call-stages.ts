import type { AgentRun } from "@app/common/features/agent-runs/types";
import type { AiRuntimeActivitySource } from "@app/common/features/ai-runtime/types";
import { researchActivity } from "./research-activity";
import type { AgentChatTimelineItem } from "./agent-chat-state";

type AgentToolCallTimelineItem = Extract<
  AgentChatTimelineItem,
  { type: "tool_call" }
>;

type AgentProgressTimelineItem = Extract<
  AgentChatTimelineItem,
  { type: "progress" }
>;

export type AgentActivityTimelineItem =
  AgentToolCallTimelineItem | AgentProgressTimelineItem;

export function isAgentActivityTimelineItem(
  item: AgentChatTimelineItem,
): item is AgentActivityTimelineItem {
  return item.type === "progress" || item.type === "tool_call";
}

function getAgentToolCallStatusLabel(
  status: "running" | "completed" | "failed",
): string {
  switch (status) {
    case "running":
      return "Running";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
  }
}

function getAgentToolCallTitle(item: AgentToolCallTimelineItem): string {
  const actionId = getAgentToolCallActionId(item.event.payload);
  const actionTitle = getAgentActivityPayloadString(
    item.event.payload,
    "actionTitle",
  );

  if (actionId) {
    return actionTitle?.toLowerCase() === "execute action"
      ? formatActionId(actionId)
      : (actionTitle ?? formatActionId(actionId));
  }

  return (
    actionTitle ??
    formatActionId(
      getAgentActivityPayloadString(item.event.payload, "toolName"),
    )
  );
}

export type AgentToolCallStage = {
  id: string;
  title: string;
  status: "running" | "completed" | "failed";
  toolName?: string;
  metadata?: string;
  sources?: AiRuntimeActivitySource[];
  isUpdate?: boolean;
  completedTitle?: string;
  startedToolActivityVersion?: number;
  progress: string[];
};

export function getAgentToolCallStages(
  activityItems: AgentActivityTimelineItem[],
  initialSource?: AgentRun["visibleState"]["sourceActivity"],
): AgentToolCallStage[] {
  const stages: AgentToolCallStage[] = [];
  const pendingStagesByKey = new Map<string, AgentToolCallStage[]>();

  function addUpdate(id: string, activity: NonNullable<typeof initialSource>) {
    stages.push({
      id,
      title: activity.title,
      metadata: activity.detail,
      sources: activity.sources,
      status: "completed",
      isUpdate: true,
      progress: [],
    });
  }

  if (initialSource) {
    addUpdate("initial-sources", initialSource);
  }
  for (const item of activityItems) {
    if (item.type === "progress") {
      const activity = item.event.payload.activity;
      if (
        activity?.title &&
        (activity.detail || activity.title !== "Thinking")
      ) {
        addUpdate(item.id, activity);
        continue;
      }
      const text = getAgentActivityPayloadString(item.event.payload, "text");
      if (!text) {
        continue;
      }
      const toolActivityVersion = getAgentActivityPayloadNumber(
        item.event.payload,
        "toolActivityVersion",
      );
      const stage =
        stages
          .toReversed()
          .find(
            (candidate) =>
              toolActivityVersion != null &&
              candidate.startedToolActivityVersion != null &&
              candidate.startedToolActivityVersion <= toolActivityVersion,
          ) ?? stages[stages.length - 1];
      if (stage) {
        stage.progress.push(text);
      } else {
        stages.push({
          id: item.id,
          title: "Thinking",
          status: "completed",
          progress: [text],
        });
      }
      continue;
    }

    const key =
      getAgentActivityPayloadString(item.event.payload, "toolCallId") ??
      getAgentActivityPayloadString(item.event.payload, "actionId") ??
      getAgentActivityPayloadString(item.event.payload, "toolName") ??
      item.id;

    if (item.event.eventType === "tool_call_started") {
      const payload = item.event.payload;
      const invocation = getAgentToolCallInvocationInput(payload);
      const actionId = getAgentToolCallActionId(payload);
      const toolName = getAgentActivityPayloadString(payload, "toolName");
      const actionInput = getAgentActivityPayloadRecord(invocation, "input");
      // A Memex path without an input asks for the tool's documentation.
      const label =
        actionId && !actionInput && getMemexToolCallPath(payload)
          ? undefined
          : researchActivity(actionId ?? toolName, actionInput ?? invocation);
      const stage = {
        id: item.id,
        title: label?.title ?? getAgentToolCallTitle(item),
        completedTitle: label?.completedTitle,
        sources: label?.sources,
        status: "running" as const,
        toolName,
        metadata: label ? label.metadata : getAgentToolCallMetadata(payload),
        startedToolActivityVersion: getAgentActivityPayloadNumber(
          item.event.payload,
          "toolActivityVersion",
        ),
        progress: [],
      };
      stages.push(stage);
      pendingStagesByKey.set(key, [
        ...(pendingStagesByKey.get(key) ?? []),
        stage,
      ]);
      continue;
    }

    const [pendingStage, ...remainingStages] =
      pendingStagesByKey.get(key) ?? [];
    if (pendingStage) {
      pendingStage.status =
        item.event.payload.ok === false ? "failed" : "completed";
      if (pendingStage.status === "completed") {
        if (pendingStage.toolName === "webSearch") {
          const output = getAgentActivityPayloadRecord(
            item.event.payload,
            "output",
          );
          const result = researchActivity("webSearch", output);
          if (result?.metadata) {
            pendingStage.completedTitle = result.completedTitle;
            pendingStage.metadata = result.metadata;
            pendingStage.sources = result.sources;
          }
        }
        if (pendingStage.completedTitle) {
          pendingStage.title = pendingStage.completedTitle;
        }
      }
      pendingStagesByKey.set(key, remainingStages);
      continue;
    }

    stages.push({
      id: item.id,
      title: getAgentToolCallTitle(item),
      status: item.event.payload.ok === false ? "failed" : "completed",
      toolName: getAgentActivityPayloadString(item.event.payload, "toolName"),
      metadata: getAgentToolCallMetadata(item.event.payload),
      startedToolActivityVersion: getAgentActivityPayloadNumber(
        item.event.payload,
        "toolActivityVersion",
      ),
      progress: [],
    });
  }

  return stages;
}

function formatActionId(actionId: string | undefined): string {
  if (!actionId) {
    return "Memex action";
  }

  return actionId
    .split(".")
    .toReversed()
    .join(" ")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function getAgentToolCallAriaLabel(stage: AgentToolCallStage): string {
  const metadata = stage.metadata ? `, ${stage.metadata}` : "";
  return `${stage.title}${metadata}: ${getAgentToolCallStatusLabel(stage.status)}`;
}

/** The path of a Memex read or write call. Tools of the provider use path for files. */
function getMemexToolCallPath(
  payload: Record<string, unknown>,
): string | undefined {
  const toolName = getAgentActivityPayloadString(payload, "toolName") ?? "";
  const input = getAgentToolCallInvocationInput(payload);
  if (!input) return undefined;
  if (
    /memex.*(read|write)$/i.test(toolName) ||
    (toolName === "read" && input.input != null)
  ) {
    return getAgentActivityPayloadString(input, "path");
  }
  return undefined;
}

function getAgentToolCallActionId(
  payload: Record<string, unknown>,
): string | undefined {
  return (
    getMemexToolCallPath(payload) ??
    getAgentActivityPayloadString(payload, "actionId") ??
    getAgentActivityPayloadString(payload, "action_id") ??
    getAgentActivityPayloadString(
      getAgentToolCallInvocationInput(payload) ?? {},
      "actionId",
    ) ??
    getAgentActivityPayloadString(
      getAgentToolCallInvocationInput(payload) ?? {},
      "action_id",
    )
  );
}

function getAgentToolCallMetadata(
  payload: Record<string, unknown>,
): string | undefined {
  const actionId = getAgentToolCallActionId(payload);
  const invocationInput = getAgentToolCallInvocationInput(payload);
  const actionInput =
    actionId && getAgentActivityPayloadRecord(invocationInput, "input")
      ? getAgentActivityPayloadRecord(invocationInput, "input")
      : invocationInput;
  const inputPreview = getAgentToolCallInputPreview(actionInput);
  const callName =
    actionId ?? getAgentActivityPayloadString(payload, "toolName");

  return [callName, inputPreview].filter(Boolean).join(" · ") || undefined;
}

function getAgentToolCallInvocationInput(
  payload: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const toolInvocation = getAgentActivityPayloadRecord(
    payload,
    "toolInvocation",
  );

  const input =
    getAgentActivityPayloadRecord(payload, "input") ??
    getAgentActivityPayloadRecord(payload, "args") ??
    getAgentActivityPayloadRecord(payload, "arguments") ??
    getAgentActivityPayloadRecord(toolInvocation, "input") ??
    getAgentActivityPayloadRecord(toolInvocation, "args") ??
    getAgentActivityPayloadRecord(toolInvocation, "arguments");
  if (input?.server === "memex")
    return getAgentActivityPayloadRecord(input, "arguments");
  const raw = getAgentActivityPayloadRecord(input, "rawInput");
  return getAgentActivityPayloadRecord(raw, "arguments") ?? raw ?? input;
}

const AGENT_TOOL_CALL_PREVIEW_KEYS = [
  "query",
  "queries",
  "tagName",
  "name",
  "title",
  "url",
  "contentId",
  "contentEntityId",
  "viewId",
  "limit",
] as const;

function getAgentToolCallInputPreview(
  input: Record<string, unknown> | undefined,
): string | undefined {
  if (!input) return undefined;

  const previewParts: string[] = [];
  for (const key of AGENT_TOOL_CALL_PREVIEW_KEYS) {
    const value = formatAgentToolCallPreviewValue(input[key]);
    if (!value) continue;

    previewParts.push(`${key}: ${value}`);
    if (previewParts.length === 2) break;
  }

  return previewParts.join(" · ") || undefined;
}

function formatAgentToolCallPreviewValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    const normalized = value.trim().replace(/\s+/g, " ");
    if (!normalized) return undefined;
    return normalized.length > 56 ? `${normalized.slice(0, 53)}…` : normalized;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value) && value.length > 0) {
    const values = value
      .slice(0, 2)
      .map(formatAgentToolCallPreviewValue)
      .filter((item): item is string => Boolean(item));
    if (values.length > 0) {
      return `${values.join(", ")}${value.length > 2 ? ", …" : ""}`;
    }
    return `${value.length} items`;
  }
  return undefined;
}

export function getAgentActivityPayloadString(
  payload: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function getAgentActivityPayloadNumber(
  payload: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function getAgentActivityPayloadRecord(
  payload: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const value = payload?.[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
