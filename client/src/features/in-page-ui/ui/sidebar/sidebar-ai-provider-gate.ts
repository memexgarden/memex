import { Effect } from "effect";
import type { SidebarLogicDependencies } from "./logic-state";

/**
 * Shows the AI setup in place of Ask when the tab knows that no AI provider is
 * connected. It never waits for the server: while the tab does not know, Ask
 * opens, and the chat asks for a provider when it sends a question.
 */
export const shouldBlockSidebarAgentChatEffect = ({
  globalLogic,
  uiCapabilities,
}: Pick<
  SidebarLogicDependencies,
  "globalLogic" | "uiCapabilities"
>): Effect.Effect<boolean, unknown> =>
  Effect.suspend(() => {
    const { settingsLoadState, aiProviderConnectionsLoadState } =
      globalLogic.plugins.settings.state;
    if (
      settingsLoadState !== "success" ||
      aiProviderConnectionsLoadState !== "success"
    ) {
      return Effect.succeed(false);
    }
    return Effect.tryPromise({
      try: () =>
        uiCapabilities.aiRuntime.checkAISubscriptionSetupIfMissing(globalLogic),
      catch: (error) => error,
    }).pipe(Effect.map((result) => result.status !== "connected"));
  });
