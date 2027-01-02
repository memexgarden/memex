// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOverlayStackZIndex } from "@/features/core/utils/overlay-stack";
import { createApp } from "../../../tests/index.js";
import { FrontendAppProvider } from "../../frontend-app-context";
import {
  OverlayEnvironmentProvider,
  OverlayRegistryProvider,
  useOverlay,
} from "./index";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const app = createApp({
  fetch: () => Promise.reject(new Error("These tests send no requests")),
});

/** Orders the overlays of one React root, as the global UI state does. */
function createRegistry() {
  let entries: { id: string; close: () => void }[] = [];
  const unregisterOverlay = (id: string) => {
    entries = entries.filter((entry) => entry.id !== id);
  };
  return {
    registerOverlay: (entry: { id: string; close: () => void }) => {
      unregisterOverlay(entry.id);
      entries.push(entry);
    },
    unregisterOverlay,
    getOverlayZIndex: (id: string) =>
      getOverlayStackZIndex(
        entries.findIndex((entry) => entry.id === id),
        entries.length,
      ),
    /** What Escape and the back button of Android do. */
    closeTop: () => act(() => entries.at(-1)?.close()),
  };
}

type Registry = ReturnType<typeof createRegistry>;

function Popup(options: {
  isOpen: boolean;
  overlayId?: string;
  onClose: () => void;
  shouldClose?: () => boolean;
}) {
  const overlay = useOverlay({ kind: "dialog", ...options });
  return options.isOpen ? <div {...overlay.popupProps} /> : null;
}

/** One React root with one dialog. Each root gives it the same generated ID. */
function openRoot(
  registry: Registry,
  options: { overlayId?: string; shouldClose?: () => boolean } = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const onClose = vi.fn(() => rerender(view(false)));
  const view = (isOpen: boolean) => (
    <FrontendAppProvider app={app}>
      <OverlayEnvironmentProvider anchor={container}>
        <OverlayRegistryProvider registry={registry}>
          <Popup {...options} isOpen={isOpen} onClose={onClose} />
        </OverlayRegistryProvider>
      </OverlayEnvironmentProvider>
    </FrontendAppProvider>
  );
  const { rerender } = render(view(true), { container });
  return onClose;
}

const pressOutside = () =>
  act(
    () =>
      void document.body.dispatchEvent(
        new Event("pointerdown", { bubbles: true, composed: true }),
      ),
  );

describe.each([
  ["the same ID", "dialog", "dialog"],
  ["different IDs", "below", "above"],
])("dialogs of two React roots with %s", (_, belowId, aboveId) => {
  it("closes the dialog that opened last, whichever root gets Escape", () => {
    const registry = createRegistry();
    const below = openRoot(registry, { overlayId: belowId });
    const above = openRoot(createRegistry(), { overlayId: aboveId });

    registry.closeTop();
    expect(above).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();

    registry.closeTop();
    expect(above).toHaveBeenCalledOnce();
    expect(below).toHaveBeenCalledOnce();
  });

  it("closes one dialog for each press outside", () => {
    const below = openRoot(createRegistry(), { overlayId: belowId });
    const above = openRoot(createRegistry(), { overlayId: aboveId });

    pressOutside();
    expect(above).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();

    pressOutside();
    expect(below).toHaveBeenCalledOnce();
  });
});

it("closes no dialog while the top one saves", () => {
  const registry = createRegistry();
  const below = openRoot(registry, { overlayId: "below" });
  const above = openRoot(createRegistry(), {
    overlayId: "above",
    shouldClose: () => false,
  });

  registry.closeTop();
  pressOutside();

  expect(above).not.toHaveBeenCalled();
  expect(below).not.toHaveBeenCalled();
});

it("closes the newest dialog first when two roots share a registry", () => {
  const registry = createRegistry();
  const below = openRoot(registry, { overlayId: "below" });
  const above = openRoot(registry, { overlayId: "above" });

  registry.closeTop();
  expect(above).toHaveBeenCalledOnce();
  expect(below).not.toHaveBeenCalled();
  registry.closeTop();
  expect(below).toHaveBeenCalledOnce();
});
