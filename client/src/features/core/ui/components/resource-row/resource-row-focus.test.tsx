// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import {
  Menu,
  MenuItem,
  MenuPopup,
} from "@/features/core/ui/components/responsive-menu";
import { ResourceRow } from "./index";

beforeEach(() => {
  // jsdom has no media queries; a desktop matches no phone query.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const item = (name: string) => screen.getByRole("menuitem", { name });
const isShown = (name: string) =>
  screen.queryByRole("menuitem", { name }) != null;
const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );

/** A row with its open menu, beside another open menu. */
async function openRowMenu() {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  renderInApp(
    <OverlayEnvironmentProvider anchor={document.body}>
      <ResourceRow
        itemType="tag"
        title="Birds"
        menuActions={[{ id: "edit", label: "Edit" }]}
        onMenuAction={() => {}}
      />
      <Menu open modal={false}>
        <MenuPopup anchor={anchor}>
          <MenuItem>Log out</MenuItem>
        </MenuPopup>
      </Menu>
    </OverlayEnvironmentProvider>,
  );
  const button = screen.getByRole("button", { name: "Row actions" });
  fireEvent.click(button);
  await waitFor(() => item("Edit"));
  act(() => item("Edit").focus());
  return button;
}

it("gives the focus back to the menu button when its menu closes", async () => {
  const button = await openRowMenu();

  fireEvent.click(item("Edit"));
  await nextFrame();

  expect(document.activeElement).toBe(button);
});

it("leaves the focus in another menu that had it before the row's menu closed", async () => {
  await openRowMenu();
  act(() => item("Log out").focus());
  expect(isShown("Edit")).toBe(true);

  fireEvent.pointerDown(item("Log out"));
  await waitFor(() => expect(isShown("Edit")).toBe(false));
  await nextFrame();

  expect(document.activeElement).toBe(item("Log out"));
});

it("leaves the focus in another menu that gets it while the row's menu closes", async () => {
  await openRowMenu();

  fireEvent.pointerDown(item("Log out"));
  act(() => item("Log out").focus());
  await waitFor(() => expect(isShown("Edit")).toBe(false));
  await nextFrame();

  expect(document.activeElement).toBe(item("Log out"));
});
