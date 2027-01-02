import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { PromptTemplatesBackgroundEvent } from "@/features/prompt-templates/logic/types";
import type { RpcEvent } from "@/features/web-extension-rpc/types";
import type { ExtGlobalUIState } from "../types";

interface DefaultPromptHost {
  bgModules: Pick<BackgroundModuleRemoteInterfaces, "promptTemplates">;
  getState(): Pick<ExtGlobalUIState, "defaultPrompt" | "user">;
  setState(updates: Pick<ExtGlobalUIState, "defaultPrompt">): void;
  subscribe(listener: () => void): () => void;
  report(error: unknown, context: string): void;
  /** While false, the read waits for a later change of the state. */
  canRead?: () => boolean;
  /** Another tab can change the prompt without an event for this one. */
  readsWhenShown?: boolean;
}

/**
 * Keeps the first prompt of the signed-in person in the state, so a question
 * that starts a chat shows with its text at once. Returns the function that
 * stops it.
 */
export function followDefaultPrompt({
  bgModules: { promptTemplates },
  getState,
  setState,
  subscribe,
  report,
  canRead = () => true,
  readsWhenShown = false,
}: DefaultPromptHost): () => void {
  let isStopped = false;
  let followedUserId: string | undefined;
  const isKnown = (userId: string) =>
    getState().defaultPrompt?.userId === userId;

  const readEffect = (userId: string): Effect.Effect<void> => {
    const isCurrent = () => !isStopped && followedUserId === userId;
    const known = getState().defaultPrompt;
    return Effect.tryPromise({
      try: () => promptTemplates.getDefaultPromptText({ userId }),
      catch: (error) => error,
    }).pipe(
      Effect.map((text) => {
        // An event can bring a newer text during the read.
        if (!isCurrent() || getState().defaultPrompt !== known) return;
        if (known?.text !== text) {
          setState({ defaultPrompt: { userId, text } });
        }
      }),
      Effect.catch((error) =>
        Effect.sync(() => {
          if (isCurrent()) report(error, "global-ui-state:default-prompt");
        }),
      ),
    );
  };

  const check = () => {
    const userId = getState().user?.id;
    if (userId === followedUserId || !canRead()) return;
    followedUserId = userId;
    if (userId && isKnown(userId)) return;
    if (getState().defaultPrompt) setState({ defaultPrompt: undefined });
    if (userId) void runBoundaryEffect(readEffect(userId));
  };

  const readAgain = () => {
    if (document.visibilityState !== "visible" || !followedUserId) return;
    void runBoundaryEffect(readEffect(followedUserId));
  };
  if (readsWhenShown) document.addEventListener("visibilitychange", readAgain);
  const stopEvents = promptTemplates.events.listen(
    (received: PromptTemplatesBackgroundEvent | RpcEvent) => {
      const event = (
        received.type === "RPC_EVENT" ? received.args[0] : received
      ) as PromptTemplatesBackgroundEvent;
      if (event.type !== "defaultPromptChanged") return;
      const { text, userId } = event;
      if (userId === getState().user?.id) {
        setState({ defaultPrompt: { userId, text } });
      }
    },
  );
  const stopState = subscribe(check);
  check();
  return () => {
    isStopped = true;
    document.removeEventListener("visibilitychange", readAgain);
    stopEvents();
    stopState();
  };
}
