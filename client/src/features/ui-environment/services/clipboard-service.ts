import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type {
  ClipboardRichContent,
  ClipboardServiceInterface,
  ClipboardTextCopyOptions,
} from "@/features/ui-environment/services/types";

export interface ClipboardServiceDeps {
  clipboard?: Pick<Clipboard, "write" | "writeText">;
  document?: Document;
  createClipboardItem?: (data: Record<string, Blob>) => ClipboardItem;
  /**
   * For a host that denies the clipboard API to the page, as Obsidian does to
   * the Memex sidebar. The command puts the text in the page for a moment, so
   * never set this in a document of another site.
   */
  usesCopyCommand?: boolean;
}

const writeFailed = Effect.suspend(() =>
  Effect.fail(new Error("Clipboard write failed")),
);

export class ClipboardService implements ClipboardServiceInterface {
  constructor(private readonly deps: ClipboardServiceDeps) {}

  isTextWriteAvailable(): boolean {
    return this.deps.clipboard?.writeText != null;
  }

  copyText(
    text: string,
    options: ClipboardTextCopyOptions = {},
  ): Promise<void> {
    return runBoundaryEffect(this.copyTextEffect(text, options));
  }

  copyRichContent(
    content: ClipboardRichContent,
    options: { fallbackText?: string } = {},
  ): Promise<void> {
    return runBoundaryEffect(this.copyRichContentEffect(content, options));
  }

  private copyTextEffect(
    text: string,
    options: ClipboardTextCopyOptions,
  ): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (this.deps.usesCopyCommand) {
        return this.copyWithCommandEffect(text);
      }

      const selectionFallback = options.selectionFallback ?? "none";

      if (selectionFallback === "before-api") {
        if (this.copyTextWithSelection(text)) return Effect.void;
        if (options.allowPermissionPrompt !== true) return writeFailed;
      }

      const { clipboard } = this.deps;
      if (clipboard?.writeText != null) {
        return Effect.tryPromise({
          try: () => clipboard.writeText(text),
          catch: (error) => error,
        });
      }

      return selectionFallback === "after-api-unavailable"
        ? this.copyWithCommandEffect(text)
        : writeFailed;
    });
  }

  private copyRichContentEffect(
    content: ClipboardRichContent,
    options: { fallbackText?: string },
  ): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (this.deps.usesCopyCommand) {
        return this.copyWithCommandEffect(content.plainText, content.html);
      }

      const { clipboard, createClipboardItem } = this.deps;
      if (clipboard?.write != null && createClipboardItem != null) {
        return Effect.tryPromise({
          try: () =>
            clipboard.write([
              createClipboardItem({
                "text/html": new Blob([content.html], { type: "text/html" }),
                "text/plain": new Blob([content.plainText], {
                  type: "text/plain",
                }),
              }),
            ]),
          catch: (error) => error,
        });
      }

      return options.fallbackText != null
        ? this.copyTextEffect(options.fallbackText, {})
        : writeFailed;
    });
  }

  private copyWithCommandEffect(
    text: string,
    html?: string,
  ): Effect.Effect<void, Error> {
    return Effect.suspend(() =>
      this.copyTextWithSelection(text, html) ? Effect.void : writeFailed,
    );
  }

  private copyTextWithSelection(text: string, html?: string): boolean {
    const document = this.deps.document;
    if (document == null) {
      return false;
    }

    const textarea = document.createElement("textarea");
    textarea.dataset.testid = "clipboard-selection-fallback";
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.width = "1px";
    textarea.style.height = "1px";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";

    const activeElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);

    if (html != null) {
      textarea.addEventListener("copy", (event) => {
        event.clipboardData?.setData("text/html", html);
        event.clipboardData?.setData("text/plain", text);
        event.preventDefault();
      });
    }

    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
      activeElement?.focus();
    }
  }
}
