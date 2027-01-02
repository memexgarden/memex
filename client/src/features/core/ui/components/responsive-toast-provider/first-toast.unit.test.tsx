// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { Suspense, lazy, useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import {
  hasToastRequest,
  requestToast,
  subscribeToToastRequests,
} from "./toast-requests";

const PROVIDER_LOAD_TIMEOUT_MS = 10_000;

afterEach(cleanup);

const loadProvider = vi.fn(async () => ({
  default: (await import("./index")).ResponsiveToastProvider,
}));
const LazyProvider = lazy(loadProvider);

/** What the site shell does: it loads the provider for the first toast. */
function Page() {
  const hasToasts = useSyncExternalStore(
    subscribeToToastRequests,
    hasToastRequest,
  );
  return hasToasts ? (
    <Suspense fallback={null}>
      <LazyProvider>{null}</LazyProvider>
    </Suspense>
  ) : null;
}

it("shows the toast that made the provider load", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  renderInApp(<Page />);
  expect(loadProvider).not.toHaveBeenCalled();

  await act(async () =>
    requestToast({ title: "Reddit did not connect", type: "error" }),
  );

  // The first toast also loads the provider, which is slow on a busy computer.
  expect(
    await screen.findByText(
      "Reddit did not connect",
      {},
      { timeout: PROVIDER_LOAD_TIMEOUT_MS },
    ),
  ).toBeTruthy();
  await act(async () =>
    requestToast({ title: "A second problem", type: "error" }),
  );
  expect(await screen.findByText("A second problem")).toBeTruthy();
  expect(loadProvider).toHaveBeenCalledOnce();
});
