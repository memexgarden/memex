// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "@/features/core/tests/index.js";
import { persistUIThemeToLocalStorage } from "@/features/ui-theme/utils/ui-theme-bootstrap";
import { mountSetupPage } from "./mount";

afterEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  vi.unstubAllGlobals();
});

it.each([
  { stored: "light", system: "dark", shown: "light" },
  { stored: "dark", system: "light", shown: "dark" },
  { stored: "system", system: "light", shown: "light" },
  { stored: null, system: "light", shown: "light" },
  { stored: null, system: "dark", shown: "dark" },
] as const)(
  "opens $shown for the stored theme $stored on a $system device",
  async ({ stored, system, shown }) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes(system),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    document.body.innerHTML = '<div id="root"></div>';
    if (stored) persistUIThemeToLocalStorage(stored);
    const app = createApp({
      fetch: () => Promise.reject(new Error("This page sends no requests")),
    });

    mountSetupPage(app, <p>Setup</p>);

    await vi.waitFor(() => expect(document.body.textContent).toBe("Setup"));
    await vi.waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(
        shown === "dark",
      ),
    );
  },
);
