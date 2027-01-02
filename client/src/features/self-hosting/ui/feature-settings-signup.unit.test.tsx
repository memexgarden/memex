// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InstanceFeatureSettings } from "@app/common/features/self-hosting/utils/feature-settings";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import { createApp } from "@/features/core/tests";
import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { GlobalLogicProvider } from "@/features/core/ui/global-logic-provider";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";
import { FeatureSettingsCards } from "./feature-settings-cards";

const ORIGIN = "https://instance.example";

beforeEach(() => {
  if (!window.PointerEvent) {
    Object.defineProperty(window, "PointerEvent", {
      writable: true,
      configurable: true,
      value: window.MouseEvent,
    });
  }
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
});

function createFeatures(
  allowSignUp: boolean | null = false,
): InstanceFeatureSettings {
  return {
    editable: true,
    startedAt: 1000,
    openRouter: { configured: false, restartRequired: false },
    memexServices: { connected: false },
    signIn: { allowSignUp, clientIds: {}, restartRequired: false },
  };
}

async function renderCards({
  saveFeature,
  initialAllowSignUp = false,
}: {
  saveFeature: ReturnType<typeof vi.fn>;
  initialAllowSignUp?: boolean | null;
}) {
  const captureError = vi.fn();
  const adminUpdate = {
    getFeatures: vi.fn(() =>
      Effect.succeed(createFeatures(initialAllowSignUp)),
    ),
    saveFeature,
    getMemexServices: vi.fn(() =>
      Effect.succeed({ balanceMicros: null, kind: null }),
    ),
    getPrices: vi.fn(() => Effect.never),
  };

  const baseApp = createApp({
    fetch: () => Promise.reject(new Error("These tests send no requests")),
  });
  const app = {
    ...baseApp,
    services: {
      ...baseApp.services,
      adminUpdate,
      auth: {
        getCurrentSession: async () => ({ accessToken: "token-1" }),
        getCurrentUser: async () => ({ uid: "admin-1" }),
        onAuthStateChanged: () => () => {},
      },
    },
    api: {
      ...baseApp.api,
      background: {
        errorHandling: { events: { emitDetached: captureError } },
      },
    },
  } as never;

  await act(async () => {
    render(
      <FrontendAppProvider app={app}>
        <ExtUIContext.Provider
          value={
            {
              services: { adminUpdate },
              uiCapabilities: { entitlements: {} },
            } as never
          }
        >
          <OverlayEnvironmentProvider anchor={document.body}>
            <GlobalLogicProvider>
              <ThemeProvider theme="light">
                <FeatureSettingsCards
                  auth={{
                    refreshIdToken: async () => ({
                      accessToken: "token-1",
                      refreshToken: "refresh-1",
                      expiresAt: Date.now() + 60_000,
                      tokenType: "bearer",
                      providerToken: null,
                      providerRefreshToken: null,
                      user: {} as never,
                    }),
                  }}
                  publicOrigin={ORIGIN}
                  errorHandling={
                    { events: { emitDetached: captureError } } as never
                  }
                />
              </ThemeProvider>
            </GlobalLogicProvider>
          </OverlayEnvironmentProvider>
        </ExtUIContext.Provider>
      </FrontendAppProvider>,
    );
  });

  return { adminUpdate, captureError };
}

it("renders the sign-up switch off by default with the AI key warning and saves toggles", async () => {
  const saveFeature = vi.fn(() => Effect.succeed(createFeatures(true)));
  const { captureError, adminUpdate } = await renderCards({ saveFeature });

  const toggle = screen.getByRole("switch", { name: "Allow new accounts" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(/AI keys/i)).toBeTruthy();
  expect(screen.getByText(/share links keep working/i)).toBeTruthy();

  await act(async () => {
    fireEvent.click(toggle);
  });

  expect(captureError).not.toHaveBeenCalled();
  expect(adminUpdate.getFeatures).toHaveBeenCalledOnce();
  expect(saveFeature).toHaveBeenCalledExactlyOnceWith({
    publicOrigin: ORIGIN,
    accessToken: "token-1",
    payload: { setting: "signUp", allowSignUp: true },
  });
  expect(
    screen
      .getByRole("switch", { name: "Allow new accounts" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

it("reverts the switch and shows an error when saving fails", async () => {
  const saveFeature = vi.fn(() =>
    Effect.fail(new Error("This account is not an instance administrator")),
  );
  const { captureError } = await renderCards({ saveFeature });

  const toggle = screen.getByRole("switch", { name: "Allow new accounts" });
  await act(async () => {
    fireEvent.click(toggle);
  });

  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("alert").textContent).toContain(
    "This account is not an instance administrator",
  );
  expect(captureError).toHaveBeenCalledOnce();
});

it("shows the switch as unavailable when the current sign-up setting could not be read", async () => {
  const saveFeature = vi.fn(() => Effect.succeed(createFeatures(true)));
  await renderCards({ saveFeature, initialAllowSignUp: null });

  const toggle = screen.getByRole("switch", { name: "Allow new accounts" });
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(
    screen.getByText(/could not read the current sign-up setting/i),
  ).toBeTruthy();
  fireEvent.click(toggle);
  expect(saveFeature).not.toHaveBeenCalled();
});
