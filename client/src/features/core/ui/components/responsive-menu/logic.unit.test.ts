import { expect, it, onTestFinished, vi } from "vitest";
import { ResponsivePopupLogic } from "./logic";

const details = () => ({
  isCanceled: false,
  reason: "trigger-press",
  cancel: () => undefined,
});

function setup(keepSheetMounted = true) {
  const logic = new ResponsivePopupLogic({
    initialInputs: { keepSheetMounted },
  });
  onTestFinished(() => logic.cleanup());
  return logic;
}

it("opens the menu only after its sheet had time to start", async () => {
  const logic = setup();
  logic.changeOpen(true, details());
  expect(logic.state).toMatchObject({ open: true, hasSheetStarted: false });
  await vi.waitFor(() => expect(logic.state.hasSheetStarted).toBe(true));

  logic.changeOpen(false, details());
  expect(logic.state).toMatchObject({ open: false, hasSheetStarted: false });
});

it("stays closed when the sheet closes before its menu opened", async () => {
  const logic = setup();
  logic.changeOpen(true, details());
  logic.finishClose();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(logic.state).toMatchObject({ open: false, hasSheetStarted: false });
});

it("keeps an open menu open when its owner starts to keep the sheet", () => {
  const logic = setup(false);
  logic.changeOpen(true, details());
  logic.receiveInputs({ keepSheetMounted: true });
  expect(logic.state).toMatchObject({ open: true, hasSheetStarted: true });
});
