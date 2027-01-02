// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lazyMarkdownParser } from "@/features/core/live/ui/lazy-ui-modules";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { MarkdownContent } from "./utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the text readable after a failed load, and formats it at the next try", async () => {
  vi.spyOn(lazyMarkdownParser, "load").mockRejectedValueOnce(
    new Error("The chunk is gone"),
  );
  const view = renderInApp(<MarkdownContent text="A **bold** word" query="" />);
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(view.container.textContent).toContain("A **bold** word");

  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(view.container.querySelector("strong")?.textContent).toBe("bold"),
  );
  expect(view.queryByRole("alert")).toBeNull();
});
