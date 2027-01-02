import { Effect } from "effect";

export function openAutoUpdatePermissionPopup({
  webExtAPIs,
  tabId,
}: {
  webExtAPIs: typeof chrome;
  tabId?: number;
}): Effect.Effect<void, unknown> {
  return Effect.tryPromise({
    try: async () => {
      let url = webExtAPIs.runtime.getURL(
        "prompt.html?mode=permissions&reason=auto-update",
      );
      if (tabId) {
        url += `&tabId=${tabId}`;
      }

      await webExtAPIs.windows.create({
        url,
        type: "popup",
        width: 460,
        height: 560,
        focused: true,
      });
    },
    catch: (error) => error,
  });
}
