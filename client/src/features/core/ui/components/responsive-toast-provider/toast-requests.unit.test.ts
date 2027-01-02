import { expect, it, vi } from "vitest";
import {
  hasToastRequest,
  requestToast,
  showRequestedToasts,
  subscribeToToastRequests,
} from "./toast-requests";

it("keeps the toasts that come before a provider, and shows them once", () => {
  const listener = vi.fn();
  const stopListening = subscribeToToastRequests(listener);
  expect(hasToastRequest()).toBe(false);

  requestToast({ title: "First" });
  requestToast({ title: "Second" });
  expect(hasToastRequest()).toBe(true);
  expect(listener).toHaveBeenCalledTimes(2);

  const shell = vi.fn();
  const stopShell = showRequestedToasts(shell);
  expect(shell.mock.calls).toEqual([
    [{ title: "First" }],
    [{ title: "Second" }],
  ]);

  // The full in-page UI shows its provider before the shell goes away.
  const fullUi = vi.fn();
  const stopFullUi = showRequestedToasts(fullUi);
  stopShell();
  requestToast({ title: "Third" });
  expect(fullUi.mock.calls).toEqual([[{ title: "Third" }]]);
  expect(shell).toHaveBeenCalledTimes(2);

  stopFullUi();
  stopListening();
});
