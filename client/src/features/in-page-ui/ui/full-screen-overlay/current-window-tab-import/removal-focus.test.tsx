// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TagEntity } from "@app/common/features/page-interactions/types";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { createApp } from "@/features/core/tests/index.js";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
import { setupGlobalUILogicTest } from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import type { TagPickerProps } from "@/features/tag-picker/types";
import { CurrentWindowTabImportOverlay } from "./index";

beforeEach(() => {
  // The test DOM has no animations and no method that lists them.
  Element.prototype.getAnimations = () => [];
});

afterEach(cleanup);

const TABS = [1, 2, 3].map((tabId) => ({
  tabId,
  title: `Tab ${tabId}`,
  url: `https://example.com/${tabId}`,
}));
const TAGS = ["Alpha", "Beta"].map(
  (name) => ({ id: name, name }) as unknown as TagEntity,
);

/** Stands in for the picker and selects each tag with one button. */
function PickBothTags({ onSelect }: TagPickerProps) {
  return (
    <button
      type="button"
      onClick={() => TAGS.forEach((tag) => onSelect?.(tag))}
    >
      Pick both
    </button>
  );
}

async function openOverlay() {
  const { globalLogic, bgModules, services } = await setupGlobalUILogicTest({
    remote: {
      pageInteractions: {
        getCurrentWindowTabImportPreview: async () => ({
          supportedTabs: TABS,
          unsupportedTabs: [],
        }),
      },
    },
  });
  globalLogic.plugins.tags.cacheTagEntities(TAGS);
  const app = createApp({
    fetch: () => Promise.reject(new Error("These tests send no requests")),
  });
  render(
    <FrontendAppProvider app={app}>
      <OverlayEnvironmentProvider anchor={document.body}>
        <ExtUIContext.Provider
          value={
            { globalLogic, bgModules, services } as unknown as ExtUIContextType
          }
        >
          <CurrentWindowTabImportOverlay
            ResolvedImage={() => null}
            TagPicker={PickBothTags}
          />
        </ExtUIContext.Provider>
      </OverlayEnvironmentProvider>
    </FrontendAppProvider>,
  );
  await screen.findByRole("button", { name: "Remove Tab 1" });
}

const button = (name: string) => screen.getByRole("button", { name });

/** A keyboard press gives a click with detail 0, a mouse one with detail 1. */
async function press(name: string, detail = 0) {
  await act(async () => {
    button(name).focus();
  });
  await act(async () => {
    fireEvent.click(button(name), { detail });
  });
}

it("moves the focus to the tab beside a removed one, then to the empty list", async () => {
  await openOverlay();

  await press("Remove Tab 2");
  expect(document.activeElement).toBe(button("Remove Tab 3"));
  await press("Remove Tab 3");
  expect(document.activeElement).toBe(button("Remove Tab 1"));
  await press("Remove Tab 1");
  expect(document.activeElement?.textContent).toBe("No supported tabs found.");
});

it("does not move the focus to another tab for a mouse click", async () => {
  await openOverlay();

  await press("Remove Tab 2", 1);

  expect(screen.queryByRole("button", { name: "Remove Tab 2" })).toBeNull();
  expect(document.activeElement).not.toBe(button("Remove Tab 3"));
});

it("moves the focus to the tag beside a removed one, then to Add tag", async () => {
  await openOverlay();
  await press("Add tag");
  await press("Pick both");

  await act(async () => button("Alpha").focus());
  await press("Remove Alpha");
  expect(document.activeElement).toBe(button("Beta"));
  await press("Remove Beta");
  expect(document.activeElement).toBe(button("Add tag"));
});
