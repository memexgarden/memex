import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import { runRpcRead } from "@/features/core/utils/rpc/run-rpc-read";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import type {
  LibraryResourcesBackgroundEvent,
  LibraryResourcesBackgroundRemoteInterface,
  LibraryResourcesBackgroundState,
} from "./types";

export interface LibraryResourcesBackgroundDeps extends BackgroundModuleDeps {}

export class LibraryResourcesBackgroundLogic extends LogicWithRPC<
  LibraryResourcesBackgroundDeps,
  LibraryResourcesBackgroundState,
  LibraryResourcesBackgroundEvent,
  LibraryResourcesBackgroundRemoteInterface
> {
  remoteInterface: LibraryResourcesBackgroundRemoteInterface =
    this.createRemoteInterface({
      events: this.events,
      listResources: this.listResources,
      setViewPublic: this.setViewPublic,
    });

  constructor(deps: LibraryResourcesBackgroundDeps) {
    super({ deps, initialState: {} });
  }

  listResources(
    input: Parameters<
      LibraryResourcesBackgroundRemoteInterface["listResources"]
    >[0],
  ) {
    return this.withRpcReadSignal((signal) =>
      runRpcRead(
        Effect.gen({ self: this }, function* () {
          const scope = input?.scope ?? { type: "currentUser" as const };
          let currentUserId: string | null = null;
          if (scope.type === "currentUser") {
            const { auth } = this.deps.services;
            const user = yield* cacheRead(() => auth.getCurrentUser());
            currentUserId = user?.uid ?? null;
            if (!currentUserId) return { views: [], tags: [], tagFolders: [] };
          }
          return yield* cacheRead((readSignal) =>
            this.deps.storage.libraryResources.listResources(
              currentUserId,
              input,
              { signal: readSignal },
            ),
          );
        }),
        signal,
      ),
    );
  }

  setViewPublic(
    input: Parameters<
      LibraryResourcesBackgroundRemoteInterface["setViewPublic"]
    >[0],
  ) {
    return this.deps.storage.libraryResources.setViewPublic(input);
  }
}
