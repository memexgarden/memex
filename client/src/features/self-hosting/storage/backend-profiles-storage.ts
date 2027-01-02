import { Effect } from "effect";
import type { MemexAuthSession } from "@/features/auth/types";
import { requestAuthSessionLock } from "@/features/core/utils/auth-session-lock";
import type { BrowserStorageArea } from "@/features/local-storage/storage/types";
import { attempt } from "../utils/attempt";
import type { ApprovedPairing } from "../utils/extension-pairing-helpers";
import { withStorageLock } from "../utils/extension-storage";
import {
  MEMEX_BACKEND_PROFILE_STORAGE_KEY,
  MEMEX_COMPATIBILITY_STORAGE_KEY,
  MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY,
  MEMEX_PENDING_PAIRING_STORAGE_KEY,
  type CompatibilityStore,
  type MemexBackendProfile,
  type MemexBackendProfileStore,
  type MemexPendingConnectRequestSummary,
} from "../utils/profiles";
import { memexBackendProfileStoreSchema } from "../utils/profile-store-schema";

function readAccountId(stored: unknown): string | null {
  if (typeof stored !== "string") return null;
  try {
    const session = JSON.parse(stored) as Partial<MemexAuthSession> | null;
    return session?.access_token && session.refresh_token
      ? (session.user?.id ?? null)
      : null;
  } catch {
    return null;
  }
}

/** By nonce. */
export type StoredApprovals = Record<string, ApprovedPairing>;

export type ServerRemoval = {
  removed: MemexBackendProfile;
  /** The servers that stay. */
  store: MemexBackendProfileStore;
};

export class BackendProfilesStorage {
  constructor(
    private readonly deps: {
      storage: BrowserStorageArea;
      locks: Pick<LockManager, "request">;
    },
  ) {}

  withServersLock<A>(
    work: Effect.Effect<A, unknown>,
  ): Effect.Effect<A, unknown> {
    return withStorageLock(
      MEMEX_BACKEND_PROFILE_STORAGE_KEY,
      work,
      this.deps.locks,
    );
  }

  getServers(): Effect.Effect<MemexBackendProfileStore | null, unknown> {
    return this.read(MEMEX_BACKEND_PROFILE_STORAGE_KEY).pipe(
      Effect.map(
        (value) => memexBackendProfileStoreSchema.safeParse(value).data ?? null,
      ),
    );
  }

  saveStore(store: MemexBackendProfileStore): Effect.Effect<void, unknown> {
    return Effect.try({
      try: () => memexBackendProfileStoreSchema.parse(store),
      catch: (error) => error,
    }).pipe(
      Effect.flatMap((value) =>
        this.write({ [MEMEX_BACKEND_PROFILE_STORAGE_KEY]: value }),
      ),
    );
  }

  /** The account of a stored session, or null without one. */
  getAccountId(storageKey: string): Effect.Effect<string | null, unknown> {
    return this.read(storageKey).pipe(Effect.map(readAccountId));
  }

  /** Drops a stored session. Its server keeps the session. */
  removeAuthStorage(storageKey: string): Effect.Effect<void, unknown> {
    return attempt(() => this.deps.storage.remove(storageKey));
  }

  withRequestsLock<A>(
    work: Effect.Effect<A, unknown>,
  ): Effect.Effect<A, unknown> {
    return withStorageLock(
      MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY,
      work,
      this.deps.locks,
    );
  }

  /** Run it in the lock of the requests. */
  saveRequests(
    requests: MemexPendingConnectRequestSummary[],
  ): Effect.Effect<void, unknown> {
    return this.write({
      [MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY]: requests,
    });
  }

  hasRequests(): Effect.Effect<boolean, unknown> {
    return this.read(MEMEX_PENDING_CONNECT_REQUESTS_STORAGE_KEY).pipe(
      Effect.map((stored) => Array.isArray(stored) && stored.length > 0),
    );
  }

  withApprovalsLock<A>(
    work: Effect.Effect<A, unknown>,
  ): Effect.Effect<A, unknown> {
    return withStorageLock(
      MEMEX_PENDING_PAIRING_STORAGE_KEY,
      work,
      this.deps.locks,
    );
  }

  getApprovals(): Effect.Effect<StoredApprovals, unknown> {
    return this.read(MEMEX_PENDING_PAIRING_STORAGE_KEY).pipe(
      Effect.map((stored) => (stored as StoredApprovals | undefined) ?? {}),
    );
  }

  saveApprovals(approvals: StoredApprovals): Effect.Effect<void, unknown> {
    return this.write({ [MEMEX_PENDING_PAIRING_STORAGE_KEY]: approvals });
  }

  updateCompatibility(
    change: (stored: {
      servers: MemexBackendProfile[];
      compatibility: CompatibilityStore;
    }) => CompatibilityStore | null,
  ): Effect.Effect<void, unknown> {
    return this.withCompatibilityLock(
      Effect.gen({ self: this }, function* () {
        const servers = (yield* this.getServers())?.profiles ?? [];
        const compatibility = yield* this.getCompatibility();
        const changed = change({ servers, compatibility });
        if (changed) {
          yield* this.write({ [MEMEX_COMPATIBILITY_STORAGE_KEY]: changed });
        }
      }),
    );
  }

  /**
   * Removes the session of a server, then the server. Run it in the lock of the
   * servers.
   */
  removeServer({
    plan,
    keepCompatibility,
  }: {
    /** Throws when the server must stay. */
    plan: (store: MemexBackendProfileStore | null) => ServerRemoval;
    keepCompatibility: (
      compatibility: CompatibilityStore,
      servers: MemexBackendProfile[],
    ) => CompatibilityStore;
  }): Effect.Effect<ServerRemoval, unknown> {
    return Effect.gen({ self: this }, function* () {
      const stored = yield* this.getServers();
      const removal = yield* Effect.try({
        try: () => plan(stored),
        catch: (error) => error,
      });
      const { removed, store } = removal;
      // Without its session the background signs in again through the sign-in
      // link of the browser, so nothing may write the session until the reload.
      const releaseSession = yield* this.holdSession(removed.authStorageKey);
      // The session goes first. If the save then fails, the server stays in
      // the list and a second removal ends the work. The other order can keep
      // a session that comes back when the user adds the server again.
      yield* attempt(() =>
        this.deps.storage.remove(removed.authStorageKey),
      ).pipe(
        Effect.andThen(this.saveServers(store, keepCompatibility)),
        Effect.tapError(() => Effect.sync(releaseSession)),
      );
      return removal;
    });
  }

  private saveServers(
    store: MemexBackendProfileStore,
    keepCompatibility: (
      compatibility: CompatibilityStore,
      servers: MemexBackendProfile[],
    ) => CompatibilityStore,
  ): Effect.Effect<void, unknown> {
    return this.withCompatibilityLock(
      Effect.gen({ self: this }, function* () {
        const compatibility = yield* this.getCompatibility();
        // One write for both. A removed server is no longer in the list, so
        // nobody could repeat a second write that failed, and its answer would
        // stay.
        yield* this.write({
          [MEMEX_BACKEND_PROFILE_STORAGE_KEY]: store,
          [MEMEX_COMPATIBILITY_STORAGE_KEY]: keepCompatibility(
            compatibility,
            store.profiles,
          ),
        });
      }),
    );
  }

  private withCompatibilityLock<A>(
    work: Effect.Effect<A, unknown>,
  ): Effect.Effect<A, unknown> {
    return withStorageLock(
      MEMEX_COMPATIBILITY_STORAGE_KEY,
      work,
      this.deps.locks,
    );
  }

  private getCompatibility(): Effect.Effect<CompatibilityStore, unknown> {
    return this.read(MEMEX_COMPATIBILITY_STORAGE_KEY).pipe(
      Effect.map((value) => (value as CompatibilityStore | undefined) ?? {}),
    );
  }

  /**
   * Keeps every auth client of the extension from writing this session, until
   * the extension reloads or the returned function runs. A sign-in that does
   * not end in time is not waited for.
   */
  private holdSession(authStorageKey: string): Effect.Effect<() => void> {
    return Effect.callback((resume) => {
      requestAuthSessionLock({
        lock: this.deps.locks,
        storageKey: authStorageKey,
        run: () =>
          new Promise<void>((release) => {
            resume(Effect.succeed(release));
          }),
      }).catch(() => resume(Effect.succeed(() => undefined)));
    });
  }

  private read(key: string): Effect.Effect<unknown, unknown> {
    return attempt(() => this.deps.storage.get(key)).pipe(
      Effect.map((values): unknown => values[key]),
    );
  }

  private write(items: Record<string, unknown>): Effect.Effect<void, unknown> {
    return attempt(() => this.deps.storage.set(items));
  }
}
