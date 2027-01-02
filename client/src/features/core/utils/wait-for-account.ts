import { Effect } from "effect";
import { waitForState } from "./wait-for-state";
import type { ExtGlobalUIState } from "@/features/global-ui-state/types";

interface AccountHolder {
  readonly state: Pick<ExtGlobalUIState, "loadState" | "user">;
  subscribe(listener: () => void): () => void;
}

/**
 * The id of the account, or undefined without one. The buttons of a page can
 * be there before the account, so a press on them waits for it.
 */
export const waitForAccount = (
  globalLogic: AccountHolder,
): Effect.Effect<string | undefined> =>
  waitForState(
    globalLogic,
    () => globalLogic.state.loadState !== "running" || undefined,
  ).pipe(Effect.map(() => globalLogic.state.user?.id));
