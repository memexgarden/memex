import { Effect } from "effect";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import { isOpenPage } from "@/features/in-page-ui/utils/page-address";

type SettingsReader = Pick<
  ContentScriptGlobalUILogic["plugins"]["settings"],
  "state" | "subscribe"
>;

/** Counts from the end of the loads, when only the first render is left. */
const UI_READY_TIMEOUT = "10 seconds";

/**
 * Tells the standby when the in-page UI handles its events. The toolbar of a
 * selection needs only the settings, and it holds a save itself. The rest waits
 * until the sidebar listens and the open page loaded.
 */
export function followUiReadiness(
  globalLogic: Pick<
    ContentScriptGlobalUILogic,
    "events" | "state" | "subscribe"
  > & { plugins: { settings: SettingsReader } },
  standby: Pick<InPageStandbyHandoff, "handleToolbarReady" | "handleUiReady">,
) {
  const { settings } = globalLogic.plugins;
  let isStopped = false;
  let doesToolbarListen = false;
  const checkToolbar = () => {
    if (isStopped || !doesToolbarListen || !settings.state.settings) return;
    stopFollowingSettings();
    standby.handleToolbarReady(globalLogic.events, isOpenPage);
  };
  const stopFollowingSettings = settings.subscribe(checkToolbar);
  const ready = Promise.withResolvers<void>();
  let doesSidebarListen = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (isStopped) return;
    const { loadState, csLoadState } = globalLogic.state;
    // After a failed account load the sidebar stays silent and the UI shows
    // the error, so the actions do not wait for it.
    const isAccountSettled =
      loadState === "error" || (loadState === "success" && doesSidebarListen);
    if (
      !isAccountSettled ||
      (csLoadState !== "success" && csLoadState !== "error")
    ) {
      return;
    }
    unsubscribe();
    // The other parts of the UI start to listen in the same task.
    readyTimer = setTimeout(() => {
      readyTimer = undefined;
      if (isStopped) return;
      standby.handleUiReady(globalLogic.events, isOpenPage);
      ready.resolve();
    });
  };
  const unsubscribe = globalLogic.subscribe(check);
  const stop = () => {
    if (isStopped) return;
    isStopped = true;
    stopFollowingSettings();
    unsubscribe();
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer);
      readyTimer = undefined;
    }
  };
  return {
    stop,
    handleToolbarReady: () => {
      if (isStopped) return;
      doesToolbarListen = true;
      checkToolbar();
    },
    /** The sidebar calls it each time it starts to listen. */
    handleSidebarReady: () => {
      if (isStopped) return;
      // The sidebar stops listening while the account loads.
      doesSidebarListen = globalLogic.state.loadState === "success";
      check();
    },
    /** Fails when the UI never listens, as after a crash of its first render. */
    waitUntilReady: Effect.promise(() => ready.promise).pipe(
      Effect.timeoutOrElse({
        duration: UI_READY_TIMEOUT,
        orElse: () =>
          Effect.fail(new Error("The in-page UI did not start to listen")),
      }),
    ),
  };
}
