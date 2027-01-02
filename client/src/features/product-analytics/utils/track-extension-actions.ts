import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import type {
  RegisteredModule,
  RpcTransport,
} from "@/features/web-extension-rpc/types";

/**
 * The actions of a person in the extension. Each has a fixed name, so what
 * they save, write or tag never becomes part of an event. Reads and work in
 * the background are left out.
 */
const ACTIONS: Record<string, Record<string, string>> = {
  pageInteractions: {
    saveCurrentPage: "save page",
    saveCurrentWindowTabs: "save all tabs",
    saveTweetFromFeed: "save post",
    saveTikTokFromFeed: "save TikTok",
    saveYoutubeShortFromFeed: "save YouTube Short",
    saveFacebookReelFromFeed: "save Facebook reel",
    saveContentEntityToUserLibrary: "save item",
    uploadPdfSourceForIngestion: "save PDF",
    saveAnnotationWithRelationships: "save highlight or note",
    createAnnotation: "create highlight",
    updateAnnotation: "edit highlight or note",
    deleteAnnotation: "delete highlight or note",
    addNoteToContent: "add note",
    createNewTag: "create tag",
    addTagRelationship: "add tag",
    removeTagFromContentEntity: "remove tag",
    deletePage: "delete page",
    retryFailedUrlInboxEntry: "retry failed save",
  },
  search: {
    ensureSharedLibraryEntryLink: "share item",
    createView: "create view",
    shareView: "share view",
  },
  aiExecutions: { startExecution: "ask AI" },
  promptTemplates: { savePromptTemplate: "save prompt" },
  onboarding: { startExtensionTutorial: "start tutorial" },
  auth: { signOut: "sign out" },
};

type Track = (event: ProductAnalyticsEvent) => void;

function trackModule(
  implementation: RegisteredModule,
  actions: Record<string, string>,
  track: Track,
  now: () => number,
): RegisteredModule {
  const tracked: RegisteredModule = new Proxy(implementation, {
    get(target, property, receiver) {
      const value = Reflect.get(
        target,
        property,
        receiver === tracked ? target : receiver,
      );
      const action =
        typeof property === "string" && Object.hasOwn(actions, property)
          ? actions[property]
          : undefined;
      if (!action || typeof value !== "function") return value;
      return function (this: unknown, ...args: unknown[]) {
        const startedAt = now();
        const finish = (succeeded: boolean) =>
          track({
            name: "extension_action",
            action,
            succeeded,
            duration_ms: Math.round(now() - startedAt),
          });
        const result: unknown = Reflect.apply(value, this, args);
        if (result instanceof Promise)
          result.then(
            () => finish(true),
            () => finish(false),
          );
        return result;
      };
    },
  });
  return tracked;
}

/** Notes if each action that the extension's pages ask for worked, and how long it took. */
export function trackExtensionActions(
  transport: RpcTransport,
  track: Track,
  now: () => number = () => performance.now(),
): RpcTransport {
  return new Proxy(transport, {
    get(target, property) {
      if (property === "register") {
        return (moduleName: string, implementation: RegisteredModule) =>
          target.register(
            moduleName,
            Object.hasOwn(ACTIONS, moduleName)
              ? trackModule(implementation, ACTIONS[moduleName], track, now)
              : implementation,
          );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
