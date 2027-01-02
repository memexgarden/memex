// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { FloatingSidebarPositionLogic } from "./floating-sidebar-position-logic";

async function createPosition() {
  const logic = new FloatingSidebarPositionLogic({});
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const panel = document.createElement("div");
  const header = document.createElement("header");
  logic.setPanelElement(panel);
  logic.setHeaderElement(header);
  const drag = {
    setNodeRef: vi.fn(),
    setActivatorNodeRef: vi.fn(),
    onPointerDown: vi.fn(),
  };
  const press = {
    nativeEvent: new PointerEvent("pointerdown"),
    target: header,
    currentTarget: header,
  };
  return { logic, panel, header, drag, press };
}

it("hands the panel, its header and each press to the drag code", async () => {
  const { logic, panel, header, drag, press } = await createPosition();
  logic.connectDrag(drag);
  expect(drag.setNodeRef).toHaveBeenCalledExactlyOnceWith(panel);
  expect(drag.setActivatorNodeRef).toHaveBeenCalledExactlyOnceWith(header);
  expect(drag.onPointerDown).not.toHaveBeenCalled();
  logic.handleHeaderPointerDown(press);
  expect(drag.onPointerDown).toHaveBeenCalledExactlyOnceWith(press);
});

it("starts a drag that was pressed before the drag code was loaded", async () => {
  const { logic, drag, press } = await createPosition();
  logic.handleHeaderPointerDown(press);
  logic.connectDrag(drag);
  expect(drag.onPointerDown).toHaveBeenCalledExactlyOnceWith(press);
  logic.connectDrag(drag);
  expect(drag.onPointerDown).toHaveBeenCalledOnce();
});

it.each(["pointerup", "pointercancel"])(
  "forgets an early press after its %s",
  async (type) => {
    const { logic, drag, press } = await createPosition();
    logic.handleHeaderPointerDown(press);
    window.dispatchEvent(new PointerEvent(type));
    logic.connectDrag(drag);
    expect(drag.onPointerDown).not.toHaveBeenCalled();
  },
);
