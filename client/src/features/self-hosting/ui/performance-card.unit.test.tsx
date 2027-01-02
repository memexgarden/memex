// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { MEMEX_RUNTIME_CONFIG_GLOBAL } from "@app/common/features/self-hosting/types";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import profiles from "../../../../../server/launcher/performance-profiles.json";
import { PerformanceCard } from "./performance-card";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSavedCustom(presetsOnly: boolean) {
  vi.stubGlobal(MEMEX_RUNTIME_CONFIG_GLOBAL, {
    publicOrigin: "https://memex.example",
  });
  const values = Object.fromEntries(
    profiles.settings.map(({ id, values }) => [
      id,
      id === "postgres.sharedBuffersMb" ? values.poweruser : values.normal,
    ]),
  );
  const status = {
    catalogue: { ...profiles, presetsOnly },
    current: { preset: "custom", values },
    pending: null,
    lastResult: null,
  };
  const context = {
    services: { adminUpdate: { getPerformance: () => Effect.succeed(status) } },
    bgModules: { errorHandling: { events: { emitDetached: vi.fn() } } },
  };
  const auth = {
    refreshIdToken: async () => ({
      accessToken: "test",
      refreshToken: "test",
      expiresAt: null,
      tokenType: null,
      providerToken: null,
      providerRefreshToken: null,
    }),
  };
  renderInApp(
    <ExtUIContext.Provider value={context as never}>
      <OverlayEnvironmentProvider anchor={document.body}>
        <PerformanceCard auth={auth} />
      </OverlayEnvironmentProvider>
    </ExtUIContext.Provider>,
  );
  return within(
    await screen.findByRole("radiogroup", { name: "Performance preset" }),
  );
}

it("requires an explicit built-in preset before replacing saved Custom limits on systemd", async () => {
  const choices = await renderSavedCustom(true);
  expect(choices.queryByRole("radio", { name: /Custom/ })).toBeNull();
  expect(choices.queryByRole("radio", { checked: true })).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();

  for (const { label } of profiles.presets) {
    const radio = choices.getByRole("radio", { name: new RegExp(label) });
    fireEvent.click(radio);
    expect(choices.getByRole("radio", { checked: true })).toBe(radio);
    expect(
      screen.getByRole("button", { name: "Apply" }).hasAttribute("disabled"),
    ).toBe(false);
  }
});

it("keeps saved Custom limits visible and read-only while choosing a replacement", async () => {
  const choices = await renderSavedCustom(true);
  expect(screen.getByText("Saved custom limits")).toBeTruthy();
  expect(screen.getByText("Active")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Database \(Postgres\)/ }),
  );
  expect(await screen.findByText("1024 MB")).toBeTruthy();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("Disabled")).toBeTruthy();
  expect(screen.getByText("1 worker")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Realtime/ }));
  expect(await screen.findAllByText("1 process")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: /Search index/ }));
  expect(await screen.findByText("On demand by library")).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(choices.getByRole("radio", { name: /Eco/ }));
  expect(screen.getByText("1024 MB")).toBeTruthy();
});

it("keeps saved Custom limits editable when individual settings are supported", async () => {
  const choices = await renderSavedCustom(false);
  expect(
    choices.getByRole("radio", { name: /Custom/, checked: true }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Database \(Postgres\)/ }),
  );
  expect(await screen.findByDisplayValue("1024")).toBeTruthy();
});
