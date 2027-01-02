// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { FloatingSidebarDrag } from "./floating-sidebar-drag";
import { FloatingSidebarPositionLogic } from "./floating-sidebar-position-logic";

const pointer = (type: string, clientX: number) =>
  new PointerEvent(type, {
    bubbles: true,
    button: 0,
    clientX,
    clientY: 10,
    isPrimary: true,
  });

it("moves the panel for a drag whose press came before the drag code", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const panel = document.createElement("div");
  const header = document.createElement("div");
  const slot = document.createElement("div");
  panel.append(header, slot);
  document.body.append(panel);
  const root = createRoot(slot);
  const logic = new FloatingSidebarPositionLogic({});
  await logic.initialize();
  onTestFinished(async () => {
    await act(async () => root.unmount());
    await logic.cleanup();
    panel.remove();
    vi.unstubAllGlobals();
  });
  logic.setPanelElement(panel);
  logic.setHeaderElement(header);

  const nativeEvent = pointer("pointerdown", 10);
  header.addEventListener("pointerdown", () =>
    logic.handleHeaderPointerDown({
      nativeEvent,
      target: header,
      currentTarget: header,
    }),
  );
  header.dispatchEvent(nativeEvent);
  await act(async () =>
    root.render(<FloatingSidebarDrag positionLogic={logic} />),
  );
  expect(logic.state.isDragging).toBe(false);

  await act(async () => {
    document.dispatchEvent(pointer("pointermove", 30));
  });
  expect(logic.state.isDragging).toBe(true);
  await act(async () => {
    document.dispatchEvent(pointer("pointerup", 30));
  });
  expect(logic.state.isDragging).toBe(false);
});
