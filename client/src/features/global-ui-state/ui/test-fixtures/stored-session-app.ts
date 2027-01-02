import { onTestFinished, vi } from "vitest";
import type { UserDoc } from "@app/common/features/users/types";
import {
  SESSION_KEY,
  setupAuthAccounts,
} from "@/features/auth/utils/test-auth-accounts";
import type { CoreBackgroundModules } from "@/features/core/live/background-worker/types";
import { setupGlobalUILogicTest } from "./global-ui-harness";

/**
 * The app in a browser that holds a session of the first account, before its
 * first load. The access token is over, so the app needs the auth server to
 * read the session. The auth Logic, its session store and the database are real.
 */
export async function openAppWithStoredSession({
  isOffline = false,
  initialUser,
}: {
  /** The auth server does not answer until `server.isOffline` changes. */
  isOffline?: boolean;
  initialUser?: (user: UserDoc) => UserDoc;
} = {}) {
  const accounts = await setupAuthAccounts({ isStarted: false });
  const { first, firstUser, logic: auth, modules, server, sql } = accounts;
  localStorage.setItem(
    SESSION_KEY,
    JSON.stringify({ ...first, expires_at: 1 }),
  );
  server.isOffline = isOffline;
  await auth.initialize();
  const ui = await setupGlobalUILogicTest({
    initialUser: initialUser?.(firstUser),
    modules: { ...modules, auth } as unknown as CoreBackgroundModules,
  });
  return {
    ...accounts,
    ...ui,
    auth,
    hasStoredSession: () => localStorage.getItem(SESSION_KEY) !== null,
    /** Removes the profile. The returned function stores the same row again. */
    removeProfile: async () => {
      const { rows } = await sql.query(
        "delete from public.user_profiles where id = $1 returning *",
        [firstUser.id],
      );
      return () =>
        sql.query(
          `insert into public.user_profiles
           select * from jsonb_populate_record(null::public.user_profiles, $1::jsonb)`,
          [JSON.stringify(rows[0])],
        );
    },
  };
}

/** Runs the waits of the app fast. The database keeps its real time. */
export function speedUpWaits() {
  const wait = setTimeout;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => void vi.useRealTimers());
  return async (isDone: () => boolean) => {
    for (let step = 0; !isDone(); step += 1) {
      if (step === 2_000) throw new Error("The app still waits");
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => wait(resolve, 1));
    }
  };
}
