import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import { InstanceAuthRequestError } from "../utils/instance-api";
import {
  authUser,
  createAuthBackground,
  session,
  settle,
  userDoc,
  type AuthBackgroundTestOptions,
} from "../utils/test-auth-background";

const stored = session({ refreshToken: "stored" });

/** A page in the phone app, whose own storage has `signedInAs`. */
function openPage(
  read: Effect.Effect<AuthSessionPayload | null, unknown>,
  options: AuthBackgroundTestOptions = {},
) {
  const getSession = vi.fn(() => read);
  const t = createAuthBackground({
    isWebApp: true,
    nativeStoredSession: { getSession },
    ...options,
  });
  t.server.signInAs = authUser("a");
  return { t, getSession };
}

afterEach(() => void vi.useRealTimers());

describe("AuthBackgroundLogic in the phone app", () => {
  it("signs in with the session of the app when the page lost its own", async () => {
    const { t } = openPage(Effect.succeed(stored));
    const early = t.logic.getCurrentAuthUser();
    await t.logic.initialize();

    expect((await t.logic.getCurrentAuthUser())?.uid).toBe("a");
    expect(t.takeTrace()).toEqual(["auth.restoreStoredSession stored"]);
    await early;
  });

  it("does not ask the app when the page has a session", async () => {
    const { t, getSession } = openPage(Effect.succeed(stored), {
      signedInAs: authUser("b"),
    });
    await t.logic.initialize();

    expect((await t.logic.getCurrentAuthUser())?.uid).toBe("b");
    expect(getSession).not.toHaveBeenCalled();
  });

  it("stays signed out when the app has no session", async () => {
    const { t } = openPage(Effect.succeed(null));
    await t.logic.initialize();

    expect(t.takeTrace()).toEqual(["cache.remove", "event null false"]);
  });

  it("stays signed out after a sign-out, whose session the server refuses", async () => {
    const { t } = openPage(Effect.succeed(stored));
    t.failures.set(
      "auth.restoreStoredSession",
      new InstanceAuthRequestError(
        "Session expired. Sign in again.",
        401,
        "session_not_found",
      ),
    );
    await t.logic.initialize();

    expect(t.takeTrace()).toEqual([
      "auth.restoreStoredSession stored",
      "cache.remove",
      "event null false",
    ]);
  });

  it("does not take a restore without the server's answer for a sign-out", async () => {
    const { t } = openPage(Effect.succeed(stored), {
      cachedUser: userDoc("a"),
    });
    t.failures.set("auth.restoreStoredSession", new Error("offline"));
    await t.logic.initialize();

    expect(t.cachedUser()?.id).toBe("a");
    expect(t.events).toEqual([]);
    expect(t.takeTrace()).toEqual([
      "auth.restoreStoredSession stored",
      expect.stringMatching(/^log\.error /),
    ]);
  });

  it("stops waiting for an app that does not answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { t } = openPage(Effect.never, { cachedUser: userDoc("a") });
    const start = t.logic.initialize();
    await vi.advanceTimersByTimeAsync(10_000);
    await start;

    expect(t.cachedUser()?.id).toBe("a");
    expect(t.events).toEqual([]);
  });

  it("ends the restore at cleanup", async () => {
    const ended = vi.fn();
    const { t } = openPage(
      Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(ended))),
    );
    const start = expect(t.logic.initialize()).rejects.toThrow("cleanup");
    await settle();
    await t.logic.cleanup();
    await start;

    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
    expect(t.takeTrace()).toEqual([]);
  });
});
