// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { IconsContext } from "@/features/icons/ui/provider";
import {
  LAZY_ICON_SOURCES,
  type LazyIconSources,
} from "@/features/icons/utils/lazy-icon-sources";
import { ProviderIcon } from "./model-provider-icon";

afterEach(cleanup);

it("shows a provider logo once the phone app has loaded it", () => {
  let loaded: string | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  const sources: LazyIconSources = {
    resolve: () => loaded,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
  };
  const icons = Object.defineProperty({ claude: null }, LAZY_ICON_SOURCES, {
    value: sources,
  });
  const { container } = render(
    <IconsContext.Provider value={icons}>
      <ProviderIcon
        model={{ id: "anthropic/claude-opus-5", provider: "anthropic" }}
      />
    </IconsContext.Provider>,
  );
  expect(container.querySelector("img")).toBeNull();

  const logo = "data:image/svg+xml;base64,PHN2Zy8+";
  act(() => {
    loaded = logo;
    version += 1;
    for (const listener of listeners) listener();
  });

  expect(container.querySelector("img")?.getAttribute("src")).toBe(logo);
});
