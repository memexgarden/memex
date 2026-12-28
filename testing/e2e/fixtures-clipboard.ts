import type { Browser } from "@e2e-dev/web";

/**
 * Answers each clipboard write of the open page like Obsidian 1.16.2 does for
 * the Memex page in its sidebar. A new document starts without the denial.
 */
export async function denyClipboardWrites(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const deny = () =>
      Promise.reject(
        new DOMException(
          "Failed to execute 'writeText' on 'Clipboard': Write permission denied.",
          "NotAllowedError",
        ),
      );
    navigator.clipboard.writeText = deny;
    navigator.clipboard.write = deny;
    return null;
  });
}

/** Simulate a browser refusing the next selection-based copy, then allow retry. */
export async function denyNextCopyCommand(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const original = document.execCommand;
    document.execCommand = function (command, showUI, value) {
      if (command !== "copy")
        return original.call(document, command, showUI, value);
      document.execCommand = original;
      return false;
    };
    return null;
  });
}
