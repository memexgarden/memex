import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { MEMEX_RUNTIME_CONFIG_GLOBAL } from "@app/common/features/self-hosting/types";
import { seedOwnNote } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { setupAuthAccounts, tokensOf } from "../utils/test-auth-accounts";
import { createAuthFormLogic } from "./test-auth-form-logic";
import { closeAuthPages, createAuthPageLogic } from "./test-auth-page-logic";

const PUBLIC_ORIGIN = "https://memex.example";

/** The web and extension forms use a stored session and notes. Setup and browser navigation are local fixtures. */
async function openSignInForm({
  isGuest,
  isWebApp = false,
  recovery = false,
  signUpOpen,
}: {
  isGuest: boolean;
  isWebApp?: boolean;
  recovery?: boolean;
  signUpOpen?: boolean | "unavailable";
}) {
  const t = await setupAuthAccounts();
  const { note } = await seedOwnNote(t);
  if (isGuest) await t.logic.ensureAnonymousUser();
  Object.defineProperty(window, "location", {
    value: new URL(
      isWebApp
        ? `${PUBLIC_ORIGIN}/auth${recovery ? "?mode=recovery" : ""}`
        : "chrome-extension://jafcdndekgfbdajgmkiogbjackacckdp/options.html#auth",
    ),
  });
  Object.assign(window, {
    [MEMEX_RUNTIME_CONFIG_GLOBAL]: {
      publicOrigin: PUBLIC_ORIGIN,
      capabilities: { oauthProviders: ["google"] },
    },
  });
  vi.stubGlobal(
    MEMEX_RUNTIME_CONFIG_GLOBAL,
    Reflect.get(window, MEMEX_RUNTIME_CONFIG_GLOBAL),
  );
  const windows: { url: URL; closed: boolean; close: () => void }[] = [];
  Object.assign(window, {
    open: (url: string) => {
      const opened = {
        url: new URL(url),
        closed: false,
        close: () => {
          opened.closed = true;
        },
      };
      windows.push(opened);
      return opened;
    },
    close: () => {},
  });
  const authModule = {
    ...t.logic.remoteInterface,
    getCurrentAuthUser: vi.fn(t.logic.remoteInterface.getCurrentAuthUser),
    linkOAuthIdentity: vi.fn(t.logic.remoteInterface.linkOAuthIdentity),
    requestOAuth: vi.fn(t.logic.remoteInterface.requestOAuth),
  };
  let setupPolicy: boolean | "unavailable" = signUpOpen ?? "unavailable";
  const page = createAuthPageLogic({
    isWebApp,
    authModule: authModule as never,
    ...(signUpOpen !== undefined
      ? {
          adminUpdate: {
            setupState: () =>
              setupPolicy === "unavailable"
                ? Effect.fail(new Error("Setup unavailable"))
                : Effect.succeed({
                    needsAdmin: false,
                    signUpOpen: setupPolicy,
                    instanceSetupPending: false,
                    publicOrigin: PUBLIC_ORIGIN,
                    oauthProviders: ["google"],
                    defaults: { socialProviderMode: "disabled" as const },
                  }),
            createSetupAdmin: () => Effect.void,
          },
        }
      : {}),
  });
  onTestFinished(closeAuthPages);
  const {
    authService,
    oauthMode,
    providerLeavesGuest,
    instanceAdminSetup,
    preflight: _,
  } = page.logic.getAuthPageProps();
  const { logic: form } = createAuthFormLogic({
    authService,
    oauthMode,
    providerLeavesGuest,
    ...(signUpOpen !== undefined ? { instanceAdminSetup } : {}),
  });
  onTestFinished(() => form.cleanup());
  await form.initialize();
  if (signUpOpen === "unavailable" && !recovery) {
    expect(form.state.error).toBe("Setup unavailable");
    form.toggleMode();
  }
  onTestFinished(form.plugins.confirmation.mountDialog());
  const question = () => form.plugins.confirmation.state.request;
  return {
    ...t,
    authModule,
    form,
    windows,
    question,
    openRegistration: () => {
      setupPolicy = true;
    },
    /** The note, as the account of the session can read it. */
    readNote: async () => {
      const { data } = await t.db
        .from("content_entities")
        .select("id")
        .eq("id", note);
      return data?.length;
    },
    sessionAccount: async () => (await t.usedAccounts()).session,
  };
}

it("keeps the session and the notes of a guest who cancels", async () => {
  const t = await openSignInForm({ isGuest: true });
  const signIn = t.form.signInWithOAuth("google");
  await vi.waitFor(() => expect(t.question()).not.toBeNull());

  t.form.plugins.confirmation.cancel();
  await signIn;

  expect(t.windows).toHaveLength(0);
  expect(await t.sessionAccount()).toBe(t.guest.user.id);
  expect((await t.logic.getCurrentAuthUser())?.isAnonymous).toBe(true);
  expect(await t.readNote()).toBe(1);
});

it("opens one window for a guest who continues, and leaves the notes behind", async () => {
  const t = await openSignInForm({ isGuest: true });
  const signIn = t.form.signInWithOAuth("google");
  await vi.waitFor(() => expect(t.question()).not.toBeNull());
  t.form.plugins.confirmation.confirm();
  await vi.waitFor(() => expect(t.windows).toHaveLength(1));
  // Until the other account answers, the guest is still signed in.
  expect(await t.sessionAccount()).toBe(t.guest.user.id);

  const [opened] = t.windows;
  window.dispatchEvent(
    new window.MessageEvent("message", {
      origin: PUBLIC_ORIGIN,
      source: opened as never,
      data: {
        type: "MEMEX_AUTH_TOKEN",
        requestId: opened!.url.searchParams.get("requestId"),
        session: tokensOf(t.second),
      },
    }),
  );
  await signIn;

  expect(t.windows).toHaveLength(1);
  expect(t.form.state).toMatchObject({ success: true, isLeavingGuest: true });
  expect(await t.sessionAccount()).toBe(t.second.user.id);
  expect(await t.readNote()).toBe(0);
});

it("asks a person without a session nothing", async () => {
  const t = await openSignInForm({ isGuest: false });

  void t.form.signInWithOAuth("google");

  await vi.waitFor(() => expect(t.windows).toHaveLength(1));
  expect(t.question()).toBeNull();
});

it("keeps login mode and warns a guest with notes before provider sign-in on a closed server", async () => {
  const t = await openSignInForm({
    isGuest: true,
    isWebApp: true,
    signUpOpen: false,
  });
  expect(t.form.state).toMatchObject({
    mode: "login",
    isSignUpClosed: true,
    isConvertingAnonymousUser: false,
  });

  const signIn = t.form.signInWithOAuth("google");
  await vi.waitFor(() => expect(t.question()).not.toBeNull());
  t.form.plugins.confirmation.cancel();
  await signIn;

  expect(t.authModule.requestOAuth).not.toHaveBeenCalled();
  expect(t.authModule.linkOAuthIdentity).not.toHaveBeenCalled();
  expect(await t.sessionAccount()).toBe(t.guest.user.id);
  expect(await t.readNote()).toBe(1);
});

it("starts normal provider sign-in instead of linking a guest after confirmation on a closed server", async () => {
  const t = await openSignInForm({
    isGuest: true,
    isWebApp: true,
    signUpOpen: false,
  });
  const assign = vi.fn();
  Object.assign(window.location, { assign });

  const signIn = t.form.signInWithOAuth("google");
  await vi.waitFor(() => expect(t.question()).not.toBeNull());
  t.form.plugins.confirmation.confirm();
  await signIn;

  expect(t.authModule.linkOAuthIdentity).not.toHaveBeenCalled();
  expect(t.authModule.requestOAuth).toHaveBeenCalledOnce();
  expect(assign).toHaveBeenCalledOnce();
  const destination = new URL(assign.mock.calls[0][0]);
  expect(destination.pathname).toMatch(/\/auth\/authorize$/);
  expect(destination.searchParams.get("provider")).toBe("google");
});

it("leaves a guest signed in when provider linking cannot be checked", async () => {
  const t = await openSignInForm({
    isGuest: true,
    isWebApp: true,
    signUpOpen: "unavailable",
  });
  await t.form.signInWithOAuth("google");
  expect(t.form.state.error).toBe("Setup unavailable");
  expect(t.question()).toBeNull();
  expect(t.authModule.linkOAuthIdentity).not.toHaveBeenCalled();
  expect(t.authModule.requestOAuth).not.toHaveBeenCalled();
  expect(await t.sessionAccount()).toBe(t.guest.user.id);
  expect(await t.readNote()).toBe(1);
});

it("warns before email login after a failed attempt to link a guest account", async () => {
  const t = await openSignInForm({
    isGuest: true,
    isWebApp: true,
    signUpOpen: "unavailable",
  });
  t.openRegistration();
  const provider = t.holdNext("factor-change");
  const linking = t.form.signInWithOAuth("google");
  await provider.reached;
  provider.fail(new Error("Link failed"));
  await linking;
  expect(t.authModule.linkOAuthIdentity).toHaveBeenCalledOnce();
  expect(t.form.state.mode).toBe("login");
  t.form.setEmail(t.second.user.email!);
  t.form.setPassword("member-password");
  const login = t.form.submitEmailPassword();
  await vi.waitFor(() => expect(t.question()).not.toBeNull());
  t.form.plugins.confirmation.cancel();
  await login;
  expect(await t.sessionAccount()).toBe(t.guest.user.id);
  expect(await t.readNote()).toBe(1);
});

it.each([
  { signUpOpen: undefined, recovery: true },
  { signUpOpen: true, recovery: true },
  { signUpOpen: false, recovery: false },
  { signUpOpen: "unavailable", recovery: false },
  { signUpOpen: "unavailable", recovery: true },
] as const)(
  "keeps guest notes until email sign-in is accepted (signUpOpen $signUpOpen, recovery $recovery)",
  async ({ signUpOpen, recovery }) => {
    const t = await openSignInForm({
      isGuest: true,
      isWebApp: true,
      signUpOpen,
      recovery,
    });
    if (recovery) {
      expect(t.form.state.mode).toBe("recovery");
      t.form.setMode("login");
    }
    t.form.setEmail(t.second.user.email!);
    t.form.setPassword("member-password");
    const cancelled = t.form.submitEmailPassword();
    await vi.waitFor(() => expect(t.question()).not.toBeNull());
    t.form.plugins.confirmation.cancel();
    await cancelled;
    expect(await t.sessionAccount()).toBe(t.guest.user.id);
    expect(await t.readNote()).toBe(1);

    t.authModule.getCurrentAuthUser.mockClear();
    const accepted = t.form.submitEmailPassword();
    await vi.waitFor(() => expect(t.question()).not.toBeNull());
    t.form.plugins.confirmation.confirm();
    await accepted;
    expect(t.form.state.success).toBe(true);
    expect(t.authModule.getCurrentAuthUser).toHaveBeenCalledOnce();
    expect(await t.sessionAccount()).toBe(t.second.user.id);
    expect(await t.readNote()).toBe(0);
  },
);
