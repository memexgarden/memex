import { Effect } from "effect";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import { isMemexPage } from "@/features/core/utils/memex-url-utils";

type ContentScriptDeps = Pick<
  BackgroundModuleDeps,
  "webExtAPIs" | "contentScriptRpcClient"
> &
  Pick<
    BackgroundModuleDeps["services"],
    "permissions" | "contentScripts" | "logger"
  >;

function canHostContentScript(url: string): boolean {
  return (
    !url.startsWith("chrome://") &&
    !url.startsWith("about:") &&
    !url.startsWith("edge://") &&
    !url.startsWith("https://chrome.google.com/webstore") &&
    !isMemexPage(url)
  );
}

const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/** Unloads the content script of each open tab, then injects the new one. */
export function replaceContentScripts({
  newVersion,
  webExtAPIs,
  contentScriptRpcClient,
  permissions,
  contentScripts,
  logger,
}: ContentScriptDeps & { newVersion?: string }): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const hasPermissions = yield* call(() => permissions.hasScriptingAccess());
    const windows = yield* call(() =>
      webExtAPIs.windows.getAll({ populate: true }),
    );
    const tabs = windows.flatMap((win) => win.tabs || []);
    const version = newVersion || webExtAPIs.runtime.getManifest().version;

    const replaceInTab = Effect.fnUntraced(function* (tab: chrome.tabs.Tab) {
      const tabId = tab.id;
      const url = tab.url || tab.pendingUrl;
      if (!tabId || !url || !canHostContentScript(url)) return;
      // The script can be invalid already or not present.
      yield* call(() =>
        contentScriptRpcClient({
          tabId,
          timeoutMs: 1000,
          extraRetries: 0,
        }).lifecycle.unload({
          newVersion: version,
          canReinject: hasPermissions,
        }),
      ).pipe(Effect.ignore);
      if (!hasPermissions) return;
      yield* contentScripts.inject({ tabId }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            logger.error("Failed to reinject content script into tab", {
              tabId,
              error,
            }),
          ),
        ),
      );
    });
    // Each tab gets its script, whatever happens in another tab.
    yield* Effect.forEach(tabs, (tab) => Effect.exit(replaceInTab(tab)), {
      concurrency: "unbounded",
      discard: true,
    });
  });
}

/** Injects the content script into a page that has none and starts none. */
export function injectMissingContentScript({
  tabId,
  webExtAPIs,
  permissions,
  contentScripts,
  errorHandling,
}: Pick<ContentScriptDeps, "webExtAPIs" | "permissions" | "contentScripts"> &
  Pick<BackgroundModuleDeps["services"], "errorHandling"> & {
    tabId: number;
  }): Effect.Effect<void> {
  return Effect.gen(function* () {
    const [hasPermissions, tab] = yield* Effect.all(
      [
        call(() => permissions.hasScriptingAccess()),
        call(() => webExtAPIs.tabs.get(tabId)).pipe(
          Effect.orElseSucceed(() => null),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const url = tab?.url || tab?.pendingUrl;
    if (!hasPermissions || !url || !canHostContentScript(url)) return;

    // The loader owns the document before it can answer RPC. Its flags
    // disappear on startup failure and belong to this extension context.
    const page = yield* contentScripts.readDocument(tabId);
    if (!page || page.hasContentScript) return;
    // A navigation after this read has its own loader.
    yield* contentScripts.inject({ tabId, documentId: page.documentId });
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        errorHandling.captureError(error, {
          context: "onboarding:inject-missing-content-script",
          errorClass: "yellow",
        }),
      ),
    ),
  );
}
