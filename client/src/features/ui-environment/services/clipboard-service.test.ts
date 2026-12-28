// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClipboardService } from "./clipboard-service";

/** The error of Obsidian for a clipboard write of the embedded page. */
const deniedByHost = () =>
  Promise.reject(
    new DOMException(
      "Failed to execute 'writeText' on 'Clipboard': Write permission denied.",
      "NotAllowedError",
    ),
  );

/** The copy command of a browser, which the test DOM does not have. */
function installCopyCommand(allowed = true) {
  const copied: Record<string, string>[] = [];
  document.execCommand = vi.fn(() => {
    if (!allowed) return false;
    const field = document.activeElement as HTMLTextAreaElement;
    const selection = {
      "text/plain": field.value.slice(
        field.selectionStart ?? 0,
        field.selectionEnd ?? 0,
      ),
    };
    const custom: Record<string, string> = {};
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (type: string, value: string) => {
          custom[type] = value;
        },
      },
    });
    field.dispatchEvent(event);
    // A browser takes the data of the event only when a listener cancels it.
    copied.push(event.defaultPrevented ? custom : selection);
    return true;
  });
  return copied;
}

function createService() {
  return new ClipboardService({
    clipboard: { writeText: deniedByHost, write: deniedByHost },
    document,
    createClipboardItem: () => ({}) as ClipboardItem,
    usesCopyCommand: true,
  });
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "execCommand");
});

describe("a host that denies the clipboard API to the page, such as Obsidian", () => {
  it("still copies the text and returns the focus", async () => {
    const copied = installCopyCommand();
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    await createService().copyText("# Title\n\nText of the card");

    expect(copied).toEqual([{ "text/plain": "# Title\n\nText of the card" }]);
    expect(document.activeElement).toBe(button);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("copies during the click, while the browser still permits it", async () => {
    const copied = installCopyCommand();
    const copying = createService().copyText("Text");
    expect(copied).toEqual([{ "text/plain": "Text" }]);
    await copying;
  });

  it("still copies formatted text with its plain text", async () => {
    const copied = installCopyCommand();

    await createService().copyRichContent({
      html: "<b>Answer</b>",
      plainText: "Answer",
    });

    expect(copied).toEqual([
      { "text/html": "<b>Answer</b>", "text/plain": "Answer" },
    ]);
  });

  it("does not put the text in a page that did not ask for the command", async () => {
    const copied = installCopyCommand();
    const service = new ClipboardService({
      clipboard: { writeText: deniedByHost, write: deniedByHost },
      document,
    });
    await expect(service.copyText("Text")).rejects.toThrow("denied");
    expect(copied).toEqual([]);
  });

  it("reports a copy command that fails", async () => {
    installCopyCommand(false);
    await expect(createService().copyText("Text")).rejects.toThrow(
      "Clipboard write failed",
    );
  });
});
