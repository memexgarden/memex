import { describe, expect, it, vi } from "vitest";
import {
  SESSION_KEY,
  settled,
  setupAuthAccounts,
} from "../utils/test-auth-accounts";
import { settle } from "../utils/test-auth-background";

const readText = () => localStorage.getItem(SESSION_KEY);

/** A web app on its own instance, whose browser holds a sign-in link. */
async function setupDamaged(text: string) {
  const t = await setupAuthAccounts({
    hasLink: true,
    isStarted: false,
    outside: { isWebApp: true, sessionLink: true },
  });
  localStorage.setItem(SESSION_KEY, text);
  // The app only reports the failed reads, and does not throw them.
  t.server.isOffline = true;
  await t.logic.initialize();
  return t;
}

describe("AuthBackgroundLogic with a damaged stored session", () => {
  it.each(["{damaged", JSON.stringify({ access_token: "only-this" })])(
    "keeps the text on each read, and removes it at a sign-out: %s",
    async (text) => {
      const t = await setupDamaged(text);
      for (const read of [
        () => t.logic.hydrateCurrentUserBootBundle(),
        () => t.logic.hydrateCurrentUserProfile(),
        () => t.logic.getCurrentAuthUser({ rejectUnknown: true }),
      ])
        expect(await settled(read())).toBeInstanceOf(Error);
      expect(readText()).toBe(text);

      await t.logic.signOut();
      expect(readText()).toBeNull();
      expect(t.server.hasLink).toBe(false);
      expect(await t.authService.getCurrentUser()).toBeNull();
    },
  );

  it("reads the account again after a failed first read", async () => {
    const t = await setupDamaged("{damaged");
    localStorage.setItem(SESSION_KEY, JSON.stringify(t.first));
    expect(
      await t.logic.getCurrentAuthUser({ rejectUnknown: true }),
    ).toMatchObject({
      uid: t.first.user.id,
    });
  });

  it("hears of a sign-in in another tab that replaces the damaged session", async () => {
    const t = await setupDamaged("{damaged");
    await t.switchTo(t.first);
    t.server.isOffline = false;
    localStorage.setItem(SESSION_KEY, JSON.stringify(t.first));
    // The storage event of the other tab starts this read.
    await t.authService.getCurrentUser();
    await vi.waitFor(async () =>
      expect(await t.logic.getCurrentAuthUser()).toMatchObject({
        uid: t.first.user.id,
      }),
    );
  });

  it("remembers the account that a read finds after a refused first read", async () => {
    const t = await setupAuthAccounts({ isStarted: false });
    localStorage.setItem(SESSION_KEY, JSON.stringify(t.first));
    t.server.isOffline = true;
    const read = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("Storage refused");
    });
    await t.logic.initialize();
    await settle();
    read.mockRestore();
    const account = { uid: t.first.user.id };
    expect(
      await t.logic.getCurrentAuthUser({ rejectUnknown: true }),
    ).toMatchObject(account);
    expect(await t.logic.getCurrentAuthUser()).toMatchObject(account);
  });

  it("still lets a person sign in, which replaces the damaged session", async () => {
    const t = await setupDamaged("{damaged");
    expect(await t.logic.getCurrentAuthUser()).toBeNull();
    await t.signIn(t.second);
    expect(await t.usedAccounts()).toMatchObject({
      session: t.second.user.id,
    });
  });

  it("signs out also when the sign-in link cannot be removed", async () => {
    const t = await setupDamaged("{damaged");
    const unlink = t.holdNext("unlink");
    const signOut = t.logic.signOut();
    await unlink.reached;
    unlink.fail(new TypeError("Failed to fetch"));
    await signOut;
    expect(readText()).toBeNull();
  });

  it("keeps the session when the browser refuses to read it", async () => {
    const t = await setupDamaged("{damaged");
    const read = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("Storage refused");
    });
    expect(await settled(t.logic.signOut())).toBeInstanceOf(Error);
    read.mockRestore();
    expect(readText()).toBe("{damaged");
  });
});
