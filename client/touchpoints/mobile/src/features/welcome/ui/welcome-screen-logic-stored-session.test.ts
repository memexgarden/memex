import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MOBILE_STORED_SESSION_REQUEST_MESSAGE_TYPE,
  MOBILE_STORED_SESSION_RESULT_EVENT_TYPE,
} from "@app/common/features/auth/types";
import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import {
  setupWelcomeScreenTest,
  webViewMessage,
} from "./test-welcome-screen-setup";

const ORIGIN = "http://127.0.0.1:3000";
const OTHER_SITE = "https://other.example.com";
const base64Url = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const sessionOf = (iss: string): AuthSessionPayload => ({
  accessToken: `${base64Url({ alg: "none" })}.${base64Url({ iss, sub: "user-1" })}.sig`,
  refreshToken: "refresh-1",
  expiresAt: 4_000_000_000,
  tokenType: "bearer",
  providerToken: null,
  providerRefreshToken: null,
});
const session = sessionOf("http://127.0.0.1:54321/auth/v1");
const request = {
  type: MOBILE_STORED_SESSION_REQUEST_MESSAGE_TYPE,
  requestId: "stored-1",
};

type Test = Awaited<ReturnType<typeof setupWelcomeScreenTest>>;
const live: Test[] = [];
const setup = async () => {
  const t = await setupWelcomeScreenTest();
  live.push(t);
  return t;
};
const askFrom = (t: Test, url: string) =>
  t.viewModel().handleWebViewMessage(webViewMessage(url, request));

/** Runs the scripts of the main view in a page on `origin`. */
function answersIn(t: Test, origin: string): unknown[] {
  const answers: unknown[] = [];
  const page = new EventTarget();
  page.addEventListener(MOBILE_STORED_SESSION_RESULT_EVENT_TYPE, (event) =>
    answers.push((event as CustomEvent).detail),
  );
  for (const script of t.scriptsFor("main")) {
    // oxlint-disable-next-line no-new-func -- The web view runs this text as its page's script.
    new Function("window", "location", script)(page, { origin });
  }
  return answers;
}

afterEach(async () => {
  for (const t of live.splice(0)) await t.logic.cleanup();
});

describe("WelcomeScreenLogic stored session request", () => {
  it("answers a Memex page with the session once the app has read it", async () => {
    const t = await setup();
    const { asyncStorage, nativeAuthSession } = t.app.storage;
    await nativeAuthSession.setAuthSession(session);
    const disk = Promise.withResolvers<void>();
    const readDisk = asyncStorage.getItem.bind(asyncStorage);
    vi.spyOn(asyncStorage, "getItem").mockImplementation(async (key) => {
      await disk.promise;
      return readDisk(key);
    });
    askFrom(t, `${ORIGIN}/dashboard`);
    await t.flush();
    expect(answersIn(t, ORIGIN)).toEqual([]);

    disk.resolve();
    await vi.waitFor(() =>
      expect(answersIn(t, ORIGIN)).toEqual([
        { requestId: "stored-1", session },
      ]),
    );
    // The view can have moved to another site before the answer.
    expect(answersIn(t, OTHER_SITE)).toEqual([]);
  });

  it("answers without a session when it has none for this server", async () => {
    const t = await setup();
    t.app.globalLogic.plugins.auth.setNativeAuthSession(
      sessionOf("https://other.example.com/v1"),
    );
    askFrom(t, `${ORIGIN}/dashboard`);
    await vi.waitFor(() =>
      expect(answersIn(t, ORIGIN)).toEqual([
        { requestId: "stored-1", session: null },
      ]),
    );
  });

  it("does not answer another site", async () => {
    const t = await setup();
    t.app.globalLogic.plugins.auth.setNativeAuthSession(session);
    askFrom(t, `${OTHER_SITE}/page`);
    await t.flush();
    expect(t.scriptsFor("main")).toEqual([]);
  });
});
