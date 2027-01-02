import { mapImageContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import { createReader } from "@/features/core/logic/global-reader";
import { getOverlayStackZIndex } from "@/features/core/utils/overlay-stack";
import type {
  ContentScriptGlobalUILogic,
  GlobalUIReader,
} from "@/features/global-ui-state/types";
import { isSavedCurrentContentEntity } from "@/features/global-ui-state/utils/content-entity-save";
import type { SiteShellLogic } from "./site-shell-logic";

type SharedMembers =
  | "activateViewerContent"
  | "addContentEntitiesToCache"
  | "events"
  | "generateImageContentId"
  | "getExternalCurrentPage"
  | "getOverlayZIndex"
  | "registerOverlay"
  | "saveCurrentPage"
  | "shouldHandleEscape"
  | "showFullScreenOverlay"
  | "state"
  | "subscribe"
  | "unregisterOverlay";

type SiteShellGlobalAdapter = Pick<
  ContentScriptGlobalUILogic,
  SharedMembers
> & {
  agentChatEditor: Pick<
    ContentScriptGlobalUILogic["agentChatEditor"],
    "isFromEarlierPage"
  >;
  plugins: Pick<SiteShellLogic["plugins"], "settings">;
  reader: Pick<
    GlobalUIReader,
    "getExternalCurrentPage" | "state" | "subscribe"
  >;
};

type Overlay = Parameters<ContentScriptGlobalUILogic["registerOverlay"]>[0];

/**
 * The global Logic that the parts of a site expect. It has only what they use.
 * They keep this object when the full Logic attaches, and it then asks that
 * Logic, so they stay on the page.
 */
export function createSiteShellGlobalAdapter(shell: SiteShellLogic): {
  globalLogic: ContentScriptGlobalUILogic;
  /** Gives each call to the full Logic, which gets the open overlays. */
  attach(full: ContentScriptGlobalUILogic): void;
  /** Returns whether an overlay was open. */
  closeTopOverlay(): boolean;
} {
  let full: ContentScriptGlobalUILogic | undefined;
  let overlays: Overlay[] = [];
  const setOverlays = (next: Overlay[]) => {
    overlays = next;
    shell.setOverlayIds(next.map(({ id }) => id));
  };
  const getExternalCurrentPage = () => full?.getExternalCurrentPage() ?? null;
  const adapter: SiteShellGlobalAdapter = {
    reader: createReader(shell, { getExternalCurrentPage }),
    get state() {
      return shell.state;
    },
    subscribe: (listener) => shell.subscribe(listener),
    events: shell.events,
    get plugins() {
      return full?.plugins ?? shell.plugins;
    },
    get agentChatEditor() {
      // Without the sidebar there is no chat.
      return full?.agentChatEditor ?? { isFromEarlierPage: () => false };
    },
    addContentEntitiesToCache: (entities) =>
      full
        ? full.addContentEntitiesToCache(entities)
        : shell.addContentEntitiesToCache(entities),
    activateViewerContent: (id, options) =>
      full
        ? full.activateViewerContent(id, options)
        : shell.activateContent(id, options?.readyForStorageOps),
    generateImageContentId: (bytesBase64) =>
      mapImageContentIdDeterministic({ bytesBase64 }),
    getExternalCurrentPage,
    // The full in-page UI saves the page, because it also shows what fails.
    saveCurrentPage: async () => {
      if (full) return full.saveCurrentPage();
      if (isSavedCurrentContentEntity(shell.state)) return;
      shell.showPageAsSaved(true);
      shell.events.emitDetached({ type: "saveCurrentPage" });
    },
    showFullScreenOverlay: (overlayType, props, portalContainer) =>
      full
        ? full.showFullScreenOverlay(overlayType, props, portalContainer)
        : shell.events.emitDetached({
            type: "openFullScreenOverlay",
            overlayType,
            props,
            portalContainer,
          }),
    registerOverlay: (overlay) =>
      full
        ? full.registerOverlay(overlay)
        : setOverlays([
            ...overlays.filter(({ id }) => id !== overlay.id),
            overlay,
          ]),
    unregisterOverlay: (id) =>
      full
        ? full.unregisterOverlay(id)
        : setOverlays(overlays.filter((overlay) => overlay.id !== id)),
    getOverlayZIndex: (id) =>
      full
        ? full.getOverlayZIndex(id)
        : getOverlayStackZIndex(
            overlays.findIndex((overlay) => overlay.id === id),
            overlays.length,
          ),
    // Without the full UI there is no editor that could lose its text.
    shouldHandleEscape: (...args) => full?.shouldHandleEscape(...args) ?? true,
  };
  return {
    globalLogic: adapter as unknown as ContentScriptGlobalUILogic,
    attach: (logic) => {
      full = logic;
      const open = overlays;
      overlays = [];
      for (const overlay of open) logic.registerOverlay(overlay);
    },
    closeTopOverlay: () => {
      const top = overlays.at(-1);
      top?.close();
      return top !== undefined;
    },
  };
}
