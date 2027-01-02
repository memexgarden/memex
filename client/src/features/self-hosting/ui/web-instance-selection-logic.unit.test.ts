// @vitest-environment happy-dom
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { WebInstanceSelectionLogic } from "./web-instance-selection-logic";

const submitEvent = { preventDefault: () => {} };

async function openPage(url: string) {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL(url);
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  const logic = new WebInstanceSelectionLogic({});
  await logic.initialize();
  return { logic, assign };
}

afterEach(() => vi.restoreAllMocks());

it.each([
  { url: "https://memex.garden/auth", isCloudOffered: false },
  { url: "https://team.example/auth", isCloudOffered: true },
  { url: "http://localhost:4100/auth", isCloudOffered: true },
])("offers Memex Cloud on $url: $isCloudOffered", async (page) => {
  const { logic } = await openPage(page.url);
  expect(logic.state).toEqual({
    isCloudOffered: page.isCloudOffered,
    isFormOpen: false,
    originInput: "",
    error: null,
  });
});

it.each([
  ["memex.example.com", "https://memex.example.com/auth"],
  ["localhost.example.com", "https://localhost.example.com/auth"],
  [
    " https://memex.example.com/dashboard?a=1 ",
    "https://memex.example.com/auth",
  ],
  ["http://localhost:4200", "http://localhost:4200/auth"],
  ["https://localhost:8088", "https://localhost:8088/auth"],
  ["localhost:8088", "http://localhost:8088/auth"],
  ["localhost:443", "http://localhost:443/auth"],
  ["127.0.0.1:8088", "http://127.0.0.1:8088/auth"],
  ["[::1]:8088", "http://[::1]:8088/auth"],
])("opens the sign-in page of %s", async (input, target) => {
  const { logic, assign } = await openPage(
    "https://memex.garden/auth?next=%2Fread",
  );
  logic.openForm();
  logic.setOriginInput(input);
  logic.submitForm(submitEvent);

  expect(assign).toHaveBeenCalledExactlyOnceWith(target);
});

it.each([
  ["not a server", "Enter a valid address, for example memex.example.com."],
  [
    "http://memex.example.com",
    "The address of a Memex server must start with https://.",
  ],
])("refuses %s and lets the person correct it", async (input, message) => {
  const { logic, assign } = await openPage("https://memex.garden/auth");
  logic.openForm();
  logic.setOriginInput(input);
  logic.submitForm(submitEvent);
  expect(logic.state.error).toBe(message);
  expect(assign).not.toHaveBeenCalled();

  logic.setOriginInput("memex.example.com");
  expect(logic.state.error).toBeNull();
  logic.submitForm(submitEvent);
  expect(assign).toHaveBeenCalledOnce();
});

it("forgets the address when the form closes", async () => {
  const { logic } = await openPage("https://memex.garden/auth");
  const closed = logic.state;
  logic.openForm();
  logic.setOriginInput("not a server");
  logic.submitForm(submitEvent);
  logic.closeForm();
  expect(logic.state).toEqual(closed);
});

it("opens the sign-in page of Memex Cloud", async () => {
  const { logic, assign } = await openPage("https://team.example/auth");
  logic.openCloud();
  expect(assign).toHaveBeenCalledExactlyOnceWith("https://memex.garden/auth");
});
