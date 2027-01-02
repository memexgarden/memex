import type {
  AiProviderConnectionSummary,
  AiRuntimeConnection,
} from "@app/common/features/ai-runtime/types";
import {
  applyAiProviderConnectionSummaries,
  getAiRuntimeConnectionSummaries,
} from "@app/common/features/core/utils/ai/ai-provider-connection-summaries";
import type { UserSettings } from "@app/common/features/users/types";

function summarizeAiProviderConnection(
  connection: AiRuntimeConnection,
): AiProviderConnectionSummary {
  return {
    id: connection.id,
    provider: connection.provider,
    authMode: connection.authMode,
    status: connection.status,
  };
}

/** The summary of each connection that is not revoked. */
export function summarizeRuntimeConnections(
  connections: AiRuntimeConnection[],
): AiProviderConnectionSummary[] {
  return connections
    .filter((connection) => connection.status !== "revoked")
    .map(summarizeAiProviderConnection);
}

/**
 * Joins the runtime connections of the settings with the live ones. A live
 * connection replaces a saved one.
 */
export function joinRuntimeConnections(
  settings: UserSettings,
  liveConnections: AiProviderConnectionSummary[],
): AiProviderConnectionSummary[] {
  return [
    ...new Map(
      [...getAiRuntimeConnectionSummaries(settings), ...liveConnections].map(
        (connection) => [connection.id, connection],
      ),
    ).values(),
  ];
}

/**
 * Replaces the summary of the connection, or puts a new one first. A revoked
 * connection has no summary.
 */
export function upsertAiProviderConnectionSummary(
  currentConnections: AiProviderConnectionSummary[],
  connection: AiRuntimeConnection,
): AiProviderConnectionSummary[] {
  if (connection.status === "revoked") {
    return currentConnections.filter(({ id }) => id !== connection.id);
  }
  const summary = summarizeAiProviderConnection(connection);
  const existingIndex = currentConnections.findIndex(
    (existing) => existing.id === connection.id,
  );
  const nextConnections = [...currentConnections];
  if (existingIndex === -1) {
    nextConnections.unshift(summary);
  } else {
    nextConnections[existingIndex] = summary;
  }
  return nextConnections;
}

function haveAiProviderConnectionSummariesChanged(
  currentConnections: AiProviderConnectionSummary[],
  connections: AiProviderConnectionSummary[],
): boolean {
  return (
    currentConnections.length !== connections.length ||
    currentConnections.some((current, index) => {
      const next = connections[index];
      return (
        !next ||
        current.id !== next.id ||
        current.provider !== next.provider ||
        current.authMode !== next.authMode ||
        current.status !== next.status
      );
    })
  );
}

/**
 * Returns the settings with the given connection summaries, or null when
 * the summaries did not change.
 */
export function withAiProviderConnectionSummaries(
  settings: UserSettings,
  connections: AiProviderConnectionSummary[],
): UserSettings | null {
  if (
    !haveAiProviderConnectionSummariesChanged(
      getAiRuntimeConnectionSummaries(settings),
      connections,
    )
  ) {
    return null;
  }
  return applyAiProviderConnectionSummaries(settings, connections);
}
