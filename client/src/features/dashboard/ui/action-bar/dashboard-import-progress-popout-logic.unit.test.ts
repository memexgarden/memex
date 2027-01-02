// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DashboardImportProgressPopoutLogic } from "./dashboard-import-progress-popout-logic";

function setup(params: { isPointerOnButton: boolean; canHover?: boolean }) {
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: params.canHover ?? true,
  } as MediaQueryList);

  const addButton = document.createElement("div");
  addButton.dataset["dashboardAddContentImportAnchor"] = "true";
  document.body.append(addButton);
  // happy-dom has no pointer, so it cannot know what is hovered.
  const matches = addButton.matches.bind(addButton);
  vi.spyOn(addButton, "matches").mockImplementation((selector) =>
    selector === ":hover" ? params.isPointerOnButton : matches(selector),
  );
  const logic = new DashboardImportProgressPopoutLogic({});
  onTestFinished(async () => {
    await logic.cleanup();
    addButton.remove();
    vi.restoreAllMocks();
  });
  return { logic, addButton };
}

describe("DashboardImportProgressPopoutLogic", () => {
  it("opens the summary when the pointer was on the Add button before the summary loaded", async () => {
    const { logic } = setup({ isPointerOnButton: true });

    await logic.initialize();

    expect(logic.state.isOpen).toBe(true);
  });

  it("keeps the summary closed after a tap on the Add button of a touch screen", async () => {
    const { logic } = setup({ isPointerOnButton: true, canHover: false });

    await logic.initialize();

    expect(logic.state.isOpen).toBe(false);
  });

  it("keeps the summary closed until the pointer enters the Add button", async () => {
    const { logic, addButton } = setup({ isPointerOnButton: false });

    await logic.initialize();
    expect(logic.state.isOpen).toBe(false);

    addButton.dispatchEvent(new MouseEvent("mouseenter"));
    expect(logic.state.isOpen).toBe(true);
  });
});
