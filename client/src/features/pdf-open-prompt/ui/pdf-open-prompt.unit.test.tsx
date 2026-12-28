// @vitest-environment happy-dom
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { BackgroundPdfReaderService } from "../services/background-pdf-reader-service";
import { OPEN_PDF_MESSAGE, type OpenPdfResponse } from "../types";
import { PdfOpenPrompt } from ".";

const PDF_URL = "https://example.com/paper.pdf";

afterEach(cleanup);

/** Only the browser itself can make a click that it trusts. */
function press(button: HTMLElement): void {
  const click = createEvent.click(button);
  Object.defineProperty(click, "isTrusted", { value: true });
  fireEvent(button, click);
}

function setup({ id = "memex" as string | undefined } = {}) {
  const messages: unknown[] = [];
  const answer = Promise.withResolvers<OpenPdfResponse | undefined>();
  const remove = vi.fn();
  const reportError = vi.fn();
  const runtime = {
    id,
    sendMessage: (message: unknown) => {
      messages.push(message);
      return answer.promise;
    },
  } as unknown as typeof chrome.runtime;
  renderInApp(
    <PdfOpenPrompt
      pdfUrl={PDF_URL}
      pdfReader={new BackgroundPdfReaderService({ runtime })}
      remove={remove}
      reportError={reportError}
    />,
  );
  const button = screen.getByRole("button", { name: "Open in Memex" });
  return { answer, button, messages, remove, reportError };
}

it("asks the background once to open the PDF", async () => {
  const { answer, button, messages, reportError } = setup();
  press(button);
  await vi.waitFor(() =>
    expect(messages).toEqual([{ type: OPEN_PDF_MESSAGE, url: PDF_URL }]),
  );
  press(button);
  await act(async () => answer.resolve({ status: "success" }));
  await vi.waitFor(() => expect(button).toHaveProperty("disabled", false));
  expect(messages).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(reportError).not.toHaveBeenCalled();
});

it.each([
  [{ status: "error", message: "You are offline." }, "You are offline."],
  [undefined, "Memex did not answer. Try again."],
] as const)("shows why the PDF did not open: %o", async (response, text) => {
  const { answer, button, reportError } = setup();
  press(button);
  answer.resolve(response);
  expect((await screen.findByRole("alert")).textContent).toBe(text);
  expect(reportError).toHaveBeenCalledTimes(1);
});

it("asks for a reload after an update of the extension", async () => {
  const { button, messages } = setup({ id: "" });
  press(button);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Memex was updated. Reload this tab to use it.",
  );
  expect(messages).toEqual([]);
});

it("goes away when somebody closes it", () => {
  const { messages, remove } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(remove).toHaveBeenCalledTimes(1);
  expect(messages).toEqual([]);
});

it("shows no technical message, and reports it", async () => {
  const { answer, button, reportError } = setup();
  const failure = new Error("The message port closed.");
  press(button);
  answer.reject(failure);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Memex could not open this PDF. Try again.",
  );
  expect(reportError).toHaveBeenCalledWith(failure, "pdf-open-prompt:open");
});

it("ignores a click that a script of the page makes", () => {
  const { button, messages } = setup();
  button.click();
  expect(messages).toEqual([]);
});
