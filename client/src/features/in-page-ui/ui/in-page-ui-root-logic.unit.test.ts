import type { TaskState } from "@app/common/features/core/logic/logic";
import { expect, it, vi } from "vitest";
import { InPageUiRootLogic } from "./in-page-ui-root-logic";

async function setup(accountLoadState: TaskState = "running") {
  const onSidebarReady = vi.fn();
  const logic = new InPageUiRootLogic({
    initialInputs: { accountLoadState, onSidebarReady },
  });
  await logic.initialize();
  return {
    logic,
    loadAccount: (next: TaskState) =>
      logic.receiveInputs({ accountLoadState: next, onSidebarReady }),
  };
}

it("knows a sidebar that listens again right before the loaded account arrives", async () => {
  const { loadAccount, logic } = await setup("pristine");
  logic.handleSidebarReady();
  expect(logic.state.isSidebarReady).toBe(false);
  loadAccount("running");
  // React gives new inputs to the sidebar first.
  logic.handleSidebarReady();
  expect(logic.state.isSidebarReady).toBe(false);
  loadAccount("success");
  expect(logic.state.isSidebarReady).toBe(true);
});

it("waits for a sidebar that mounts after the account loaded, and for a new account load", async () => {
  const { loadAccount, logic } = await setup();
  loadAccount("success");
  expect(logic.state.isSidebarReady).toBe(false);
  logic.handleSidebarReady();
  expect(logic.state.isSidebarReady).toBe(true);
  loadAccount("running");
  loadAccount("success");
  expect(logic.state.isSidebarReady).toBe(false);
});

it("knows no sidebar after a failed account load", async () => {
  const { loadAccount, logic } = await setup();
  loadAccount("error");
  logic.handleSidebarReady();
  expect(logic.state.isSidebarReady).toBe(false);
});
