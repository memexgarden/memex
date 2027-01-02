import type { DetachedWindowAPI } from "happy-dom";
import { expect, it, onTestFinished, vi } from "vitest";
import { setupAuthAccounts } from "@/features/auth/utils/test-auth-accounts";
import { stubLocationReplace } from "@/features/auth/ui/test-auth-page-logic";
import { toastManager } from "@/features/core/ui/coss/toast";
import { setupDashboardLogicTest } from "./test-dashboard-logic";

async function openAccountMenu(
  pageUrl: string,
  beforeSignOut?: Promise<void> | (() => Promise<void>),
) {
  const accounts = await setupAuthAccounts();
  await accounts.signIn(accounts.first);
  await accounts.expectAccount(accounts.first.user.id);
  const { logic } = await setupDashboardLogicTest({
    remote: {
      auth: {
        signOut: async () => {
          await (typeof beforeSignOut === "function"
            ? beforeSignOut()
            : beforeSignOut);
          return accounts.logic.signOut();
        },
      },
    },
  });
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL(pageUrl);
  return { accounts, logic, replace: stubLocationReplace() };
}

it("leaves the tab of a website on its page after a logout in the extension", async () => {
  const { accounts, logic, replace } = await openAccountMenu(
    "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/208?q=private",
  );

  await logic.logout();

  expect(await accounts.authService.getCurrentUser()).toBeNull();
  expect(replace).not.toHaveBeenCalled();
});

it("opens the sign-in page after a logout in the web app", async () => {
  vi.stubEnv("ENVIRONMENT_WEB_APP", "true");
  const { accounts, logic, replace } = await openAccountMenu(
    "https://memex.garden/dashboard",
  );

  await logic.logout();

  expect(await accounts.authService.getCurrentUser()).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/auth");
});

it("returns to sign-in when the dashboard closes during web sign-out", async () => {
  vi.stubEnv("ENVIRONMENT_WEB_APP", "true");
  const pending = Promise.withResolvers<void>();
  const { accounts, logic, replace } = await openAccountMenu(
    "https://memex.garden/dashboard",
    pending.promise,
  );
  const logout = logic.logout();
  await logic.cleanup();
  expect(replace).not.toHaveBeenCalled();
  pending.resolve();
  await logout;
  expect(await accounts.authService.getCurrentUser()).toBeNull();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/auth");
});

it("shows a failed logout, and signs out on its retry", async () => {
  const addToast = vi.spyOn(toastManager, "add");
  onTestFinished(() => addToast.mockRestore());
  let isOffline = true;
  const { accounts, logic } = await openAccountMenu(
    "https://memex.garden/dashboard",
    async () => {
      if (isOffline) throw new Error("offline");
    },
  );

  await logic.logout();

  expect(logic.state.logoutState).toBe("error");
  expect(await accounts.authService.getCurrentUser()).not.toBeNull();
  expect(addToast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "error", title: "Could not log out" }),
  );

  isOffline = false;
  const retry = addToast.mock.calls[0]?.[0].actionProps?.onClick;
  retry?.({} as never);
  await vi.waitFor(() => expect(logic.state.logoutState).toBe("success"));
  expect(await accounts.authService.getCurrentUser()).toBeNull();
  expect(addToast).toHaveBeenCalledOnce();
});

it("closes the message of a failed logout with the dashboard", async () => {
  const closeToast = vi.spyOn(toastManager, "close");
  onTestFinished(() => closeToast.mockRestore());
  const { logic } = await openAccountMenu(
    "https://memex.garden/dashboard",
    async () => {
      throw new Error("offline");
    },
  );
  await logic.logout();
  closeToast.mockClear();

  await logic.cleanup();

  expect(closeToast).toHaveBeenCalledExactlyOnceWith("dashboard-logout-failed");
});
