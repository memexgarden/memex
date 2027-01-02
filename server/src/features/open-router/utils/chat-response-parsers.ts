import type { ChatSearchNeedDecision } from "../types";
import { extractJsonObject } from "./extract-json-object";

const CHAT_SEARCH_PLANNER_MAX_QUERIES = 4;

type ChatSearchPlannerPayload = {
  queries?: unknown;
};

type ChatSearchNeedPayload = {
  action?: unknown;
  rationale?: unknown;
};

function createFallbackChatSearchQueries(query: string): string[] {
  const normalizedQuery = query.trim();
  return normalizedQuery.length > 0 ? [normalizedQuery] : [];
}

function createFallbackChatSearchNeedDecision(input: {
  existingReferenceCount: number;
}): ChatSearchNeedDecision {
  return {
    action: input.existingReferenceCount > 0 ? "reuse-existing" : "search",
  };
}

function normalizeChatSearchQueries(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ).slice(0, CHAT_SEARCH_PLANNER_MAX_QUERIES);
}

export function parseChatSearchPlannerResponse(
  query: string,
  content: string,
): string[] {
  const jsonContent = extractJsonObject(content);
  if (!jsonContent) {
    return createFallbackChatSearchQueries(query);
  }

  try {
    const parsed = JSON.parse(jsonContent) as ChatSearchPlannerPayload;
    const queries = normalizeChatSearchQueries(parsed.queries);
    return queries.length > 0
      ? queries
      : createFallbackChatSearchQueries(query);
  } catch {
    return createFallbackChatSearchQueries(query);
  }
}

export function parseChatSearchNeedResponse(
  input: {
    existingReferenceCount: number;
  },
  content: string,
): ChatSearchNeedDecision {
  const jsonContent = extractJsonObject(content);
  if (!jsonContent) {
    return createFallbackChatSearchNeedDecision(input);
  }

  try {
    const parsed = JSON.parse(jsonContent) as ChatSearchNeedPayload;
    const action =
      parsed.action === "reuse-existing" || parsed.action === "search"
        ? parsed.action
        : null;
    if (!action) {
      return createFallbackChatSearchNeedDecision(input);
    }

    return {
      action,
      ...(typeof parsed.rationale === "string" &&
      parsed.rationale.trim().length > 0
        ? { rationale: parsed.rationale.trim() }
        : {}),
    };
  } catch {
    return createFallbackChatSearchNeedDecision(input);
  }
}
