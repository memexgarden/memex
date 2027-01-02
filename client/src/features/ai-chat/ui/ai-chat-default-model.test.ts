import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { AiRuntimeConnection } from "@app/common/features/ai-runtime/types";
import { SETTINGS_CONFIG } from "@app/common/features/users/types";
import { setupChatAccounts } from "./test-fixtures/ai-chat-accounts-app";
import { PROVIDER_CONNECTION } from "./test-fixtures/ai-chat-stream-lifecycle-fixtures";

/** Opens a new chat, without a chosen model, whose default cannot be read. */
async function openChatWithoutDefault(
  connections: AiRuntimeConnection[],
  error: Error,
) {
  const app = await setupChatAccounts();
  await app.bgModules.settings.updateSettings(structuredClone(SETTINGS_CONFIG));
  app.server.answers.connections = { connections };
  vi.spyOn(app.server.service, "resolveTaskSelectionEffect").mockReturnValue(
    Effect.fail(error),
  );
  const reports: string[] = [];
  app.bgModules.errorHandling.events.listen((event) => {
    if (
      event.type === "captureError" &&
      event.options?.context === "agent-chat-default-model"
    )
      reports.push((event.error as Error).message);
  });
  const logic = await app.openChat();
  await logic.modelSelection.loadSelectedModelMetadata();
  return { logic, reports };
}

it("reports a default model that could not be read", async () => {
  const error = new Error("Provider runtime returned 503");
  const { logic, reports } = await openChatWithoutDefault(
    [PROVIDER_CONNECTION],
    error,
  );

  expect(logic.state.defaultChatSelectionError).toBe(error.message);
  expect(reports).toContain(error.message);
}, 30_000);

it.each([
  {
    outcome: "no account is connected",
    connections: [],
    error: new Error("Connect an AI provider"),
  },
  {
    outcome: "the chosen account needs a new login",
    connections: [PROVIDER_CONNECTION],
    error: Object.assign(new Error("Connect an account"), {
      errorCode: "authentication_required",
    }),
  },
])(
  "shows but does not report a missing default model when $outcome",
  async ({ connections, error }) => {
    const { logic, reports } = await openChatWithoutDefault(connections, error);

    expect(logic.state.defaultChatSelectionError).toBe(error.message);
    expect(reports).toEqual([]);
  },
  30_000,
);
