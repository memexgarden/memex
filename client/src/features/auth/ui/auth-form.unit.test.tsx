// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthPage, type AuthPageProps } from "@/features/auth/ui";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const WAITING = {
  status: "waiting_for_user" as const,
  userCode: "AB-12",
  verificationUrl: "https://provider.example.com/device",
};

function createLoginService(status: object = WAITING) {
  return {
    resume: () => true,
    start: () => Effect.succeed(status as typeof WAITING),
    getStatus: () => Effect.succeed(status as typeof WAITING),
    submitCode: vi.fn(() => Effect.succeed(status as typeof WAITING)),
    complete: () => Effect.void,
    cancel: vi.fn(() => Effect.void),
    copyAndOpen: vi.fn(async () => {}),
    open: vi.fn(),
  };
}

async function renderPage(
  overrides: Partial<Omit<AuthPageProps, "authService">> & {
    authService?: Partial<AuthPageProps["authService"]>;
  } = {},
) {
  const authService = {
    authWithEmailAndPassword: vi.fn(async () => {
      throw new Error("Refused");
    }),
    sendPasswordResetEmail: vi.fn(async () => {}),
    updatePassword: vi.fn(async () => {}),
    readSessionUserId: () => Effect.succeed("account"),
    fetchSignInMethodsForEmail: async () => [],
    signInWithOAuth: vi.fn(async () => undefined),
    ...overrides.authService,
  };
  // The page reads the current session after the first render.
  await act(async () => {
    renderInApp(
      <OverlayEnvironmentProvider anchor={document.body}>
        <ThemeProvider theme="light">
          <AuthPage
            logger={{} as never}
            errorHandling={{ events: { emitDetached: vi.fn() } } as never}
            {...overrides}
            authService={authService}
          />
        </ThemeProvider>
      </OverlayEnvironmentProvider>,
    );
  });
  return authService;
}

function focusOpener(name: string) {
  // jsdom reports lost document focus when the focused dialog unmounts.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const opener = screen.getByRole<HTMLButtonElement>("button", { name });
  opener.focus();
  return opener;
}

const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const isDisabled = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name }).disabled;

describe("AuthPage pairing panel", () => {
  it.each([
    ["ChatGPT", "chatgptLogin"],
    ["Grok", "grokLogin"],
  ] as const)(
    "shows the %s code, copies it and goes back",
    async (name, input) => {
      const service = createLoginService();
      await renderPage({ [input]: service });

      expect(screen.getByText(`Connect ${name}`)).toBeTruthy();
      expect(screen.getByText("AB-12")).toBeTruthy();
      await click(`Copy code & open ${name}`);
      expect(service.copyAndOpen).toHaveBeenCalledOnce();

      await click("Back to sign-in");
      expect(service.cancel).toHaveBeenCalledOnce();
      expect(screen.queryByText("AB-12")).toBeNull();
      expect(screen.getByText("Welcome to Memex")).toBeTruthy();
    },
  );

  it.each([
    ["chatgptLogin", "Copy code & open ChatGPT"],
    ["grokLogin", "Copy code & open Grok"],
  ] as const)(
    "blocks the copy without an address (%s)",
    async (input, name) => {
      await renderPage({
        [input]: createLoginService({
          status: "waiting_for_user",
          userCode: "AB-12",
        }),
      });

      expect(isDisabled(name)).toBe(true);
    },
  );

  it.each(["chatgptLogin", "claudeLogin", "grokLogin"] as const)(
    "shows a spinner only while %s can still finish",
    async (input) => {
      await renderPage({ [input]: createLoginService({ status: "pending" }) });
      expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
      cleanup();

      await renderPage({ [input]: createLoginService({ status: "expired" }) });
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByRole("alert")).toBeTruthy();
    },
  );

  it("takes the Claude code in two steps", async () => {
    const service = createLoginService();
    await renderPage({ claudeLogin: service });
    await click("Open Claude");
    expect(service.open).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();

    type("Claude authorization code", " code-1 ");
    await click("Continue");

    expect(service.submitCode).toHaveBeenCalledExactlyOnceWith("code-1");
    expect(screen.queryByLabelText("Claude authorization code")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Back to sign-in" }),
    ).toBeTruthy();
  });
});

describe("AuthPage email form", () => {
  it("opens on request and enables sign-up for equal passwords", async () => {
    const authService = await renderPage();
    expect(screen.queryByLabelText("Email")).toBeNull();
    await click("Continue with email");

    type("Email", "ada@example.com");
    type("Password", "secret");
    type("Confirm password", "other");
    expect(screen.getByText("Passwords must match.")).toBeTruthy();
    expect(isDisabled("Sign up with email")).toBe(true);

    type("Confirm password", "secret");
    expect(screen.queryByText("Passwords must match.")).toBeNull();
    await click("Sign up with email");
    expect(
      authService.authWithEmailAndPassword,
    ).toHaveBeenCalledExactlyOnceWith("ada@example.com", "secret", "signup");
    expect(screen.getByRole("alert").textContent).toBe("Refused");
  });

  it("switches between login, sign-up and the password reset", async () => {
    const authService = await renderPage();
    await click("Continue with email");
    expect(screen.queryByText("Forgot password?")).toBeNull();

    await click("Already have an account? Log in");
    expect(screen.queryByLabelText("Confirm password")).toBeNull();
    expect(isDisabled("Log in with email")).toBe(false);

    await click("Forgot password?");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(isDisabled("Send reset link")).toBe(true);
    type("Email", "ada@example.com");
    await click("Send reset link");
    expect(authService.sendPasswordResetEmail).toHaveBeenCalledOnce();

    await click("Back to Login");
    expect(
      screen.getByRole("button", { name: "Log in with email" }),
    ).toBeTruthy();
  });

  it("asks only for the new password in recovery mode", async () => {
    window.history.replaceState(null, "", "/?mode=recovery");
    await renderPage();

    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(isDisabled("Update password")).toBe(true);
    type("Password", "secret");
    type("Confirm password", "secret");
    expect(isDisabled("Update password")).toBe(false);
  });

  it("offers only the account form for the first admin", async () => {
    await renderPage({
      instanceAdminSetup: {
        readState: () => Effect.succeed({ needsAdmin: true, signUpOpen: true }),
        createAdmin: async () => {},
      },
      webInstanceSelection: <button type="button">Self-hosted?</button>,
    });

    expect(screen.getByText("Create your admin account")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Create admin account" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Continue with email" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Self-hosted?" })).toBeNull();
  });

  it("keeps the way back of the mobile app in create-admin mode", async () => {
    await renderPage({
      instanceAdminSetup: {
        readState: () => Effect.succeed({ needsAdmin: true, signUpOpen: true }),
        createAdmin: async () => {},
      },
      instanceSelection: <button type="button">Use Memex Cloud</button>,
    });

    expect(screen.getByText("Create your admin account")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Use Memex Cloud" }),
    ).toBeTruthy();
  });

  it("keeps instance selection outside create-admin mode", async () => {
    await renderPage({
      instanceAdminSetup: {
        readState: () =>
          Effect.succeed({ needsAdmin: false, signUpOpen: true }),
        createAdmin: async () => {},
      },
      webInstanceSelection: <button type="button">Self-hosted?</button>,
    });

    expect(screen.getByRole("button", { name: "Self-hosted?" })).toBeTruthy();
    cleanup();

    window.history.replaceState(null, "", "/?mode=recovery");
    await renderPage({
      webInstanceSelection: <button type="button">Self-hosted?</button>,
    });
    expect(screen.getByRole("button", { name: "Self-hosted?" })).toBeTruthy();
  });

  it("hides sign-up and explains how to reopen it when sign-up is closed", async () => {
    const authService = await renderPage({
      oauthProviders: ["google"],
      instanceAdminSetup: {
        readState: () =>
          Effect.succeed({ needsAdmin: false, signUpOpen: false }),
        createAdmin: async () => {},
      },
    });

    expect(
      screen.getByRole("button", { name: "Continue with Google" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Sign up with Google" }),
    ).toBeNull();
    expect(screen.getByText(/administrator can open/i)).toBeTruthy();

    await click("Continue with email");
    expect(screen.queryByLabelText("Confirm password")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Don't have an account? Sign up" }),
    ).toBeNull();

    type("Email", "member@example.com");
    type("Password", "secret");
    await click("Log in with email");
    expect(
      authService.authWithEmailAndPassword,
    ).toHaveBeenCalledExactlyOnceWith("member@example.com", "secret", "login");
  });

  it("keeps sign-up hidden after Back to Login from recovery mode on a closed server", async () => {
    window.history.replaceState(null, "", "/?mode=recovery");
    await renderPage({
      instanceAdminSetup: {
        readState: () =>
          Effect.succeed({ needsAdmin: false, signUpOpen: false }),
        createAdmin: async () => {},
      },
    });

    await click("Back to Login");
    await click("Continue with email");
    expect(
      screen.queryByRole("button", { name: "Don't have an account? Sign up" }),
    ).toBeNull();
    expect(screen.getByText(/administrator can open/i)).toBeTruthy();
  });

  it.each(["Log in with email", "Continue with Google"])(
    "prevents mode changes while %s checks the current session",
    async (action) => {
      const session = Promise.withResolvers<null>();
      const getCurrentUser = vi.fn(async () => null);
      await renderPage({
        oauthProviders: ["google"],
        authService: { getCurrentUser },
        instanceAdminSetup: {
          readState: () =>
            Effect.succeed({ needsAdmin: false, signUpOpen: false }),
          createAdmin: async () => {},
        },
      });
      await click("Continue with email");
      type("Email", "member@example.com");
      type("Password", "secret");
      getCurrentUser.mockReturnValueOnce(session.promise);
      const opener = screen.getByRole("button", { name: action });
      opener.focus();
      await click(action);
      expect(opener.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(opener);
      const spinner = screen.getByRole("status", { name: "Checking session" });
      expect(opener.contains(spinner)).toBe(true);
      const otherAction =
        action === "Log in with email"
          ? "Continue with Google"
          : "Log in with email";
      expect(isDisabled(otherAction)).toBe(true);
      expect(isDisabled("Forgot password?")).toBe(true);
      await click("Forgot password?");
      expect(
        screen.queryByRole("button", { name: "Send reset link" }),
      ).toBeNull();
      await act(async () => session.resolve(null));
    },
  );

  it("keeps login mode for a share-link guest on a closed server", async () => {
    const authService = await renderPage({
      authService: {
        getCurrentUser: vi.fn(async () => ({
          uid: "guest-1",
          email: null,
          displayName: null,
          photoURL: null,
          created_at: "2026-01-01T00:00:00Z",
          isAnonymous: true,
        })),
      },
      instanceAdminSetup: {
        readState: () =>
          Effect.succeed({ needsAdmin: false, signUpOpen: false }),
        createAdmin: async () => {},
      },
    });

    await click("Continue with email");
    expect(screen.queryByLabelText("Confirm password")).toBeNull();
    type("Email", "member@example.com");
    type("Password", "secret");
    const opener = focusOpener("Log in with email");
    await click("Log in with email");
    expect(screen.getByText("Continue without your guest notes?")).toBeTruthy();
    expect(authService.authWithEmailAndPassword).not.toHaveBeenCalled();
    expect(opener.isConnected && !opener.disabled).toBe(true);
    await click("Cancel");
    expect(document.activeElement).toBe(opener);
    expect(authService.authWithEmailAndPassword).not.toHaveBeenCalled();
    await click("Log in with email");
    await click("Continue");
    expect(
      authService.authWithEmailAndPassword,
    ).toHaveBeenCalledExactlyOnceWith("member@example.com", "secret", "login");
  });

  it.each(["login", "recovery", "setup failure"])(
    "shows the guest warning before provider sign-in from %s",
    async (from) => {
      if (from === "recovery")
        window.history.replaceState(null, "", "/?mode=recovery");
      const readState = vi.fn<
        NonNullable<AuthPageProps["instanceAdminSetup"]>["readState"]
      >(() => Effect.succeed({ needsAdmin: false, signUpOpen: false }));
      if (from === "setup failure")
        readState.mockReturnValueOnce(
          Effect.fail(new Error("Setup unavailable")),
        );
      const authService = await renderPage({
        oauthProviders: ["google"],
        authService: {
          getCurrentUser: vi.fn(async () => ({
            uid: "guest-1",
            email: null,
            displayName: null,
            photoURL: null,
            created_at: "2026-01-01T00:00:00Z",
            isAnonymous: true,
          })),
        },
        instanceAdminSetup: {
          readState,
          createAdmin: async () => {},
        },
      });

      if (from === "recovery") await click("Back to Login");
      if (from === "setup failure") {
        await click("Continue with email");
        await click("Already have an account? Log in");
      }
      const opener = focusOpener("Continue with Google");
      await click("Continue with Google");
      expect(
        screen.getByText("Continue without your guest notes?"),
      ).toBeTruthy();
      expect(authService.signInWithOAuth).not.toHaveBeenCalled();

      expect(opener.isConnected && !opener.disabled).toBe(true);
      await click("Cancel");
      expect(document.activeElement).toBe(opener);
      expect(authService.signInWithOAuth).not.toHaveBeenCalled();

      await click("Continue with Google");
      await click("Continue");
      expect(authService.signInWithOAuth).toHaveBeenCalledExactlyOnceWith(
        "google",
      );
    },
  );
});
