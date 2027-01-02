import type { Browser } from "@e2e-dev/web";
import type { Locator } from "e2e";
import { IN_PAGE_UI_HOST_SELECTOR } from "../extension/in-page-ui.ts";

/** What one painted frame of the chat shows. */
export type ChatFrame = {
  /** The reference and the prompt in the bubble. Null without a bubble. */
  questionText: string | null;
  /** The editor of the composer is the one of the first frame. */
  isFirstComposer: boolean;
  composerText: string | null;
  fromTop: number | null;
  fromBottom: number | null;
};

type ChatFrameWindow = { stopChatFrames: () => ChatFrame[] };

/**
 * The AI chat ("Ask") inside the extension's in-page sidebar: its composer,
 * the references attached to the message, and the answers. Build it on
 * `extension.inPage(browser)`. Locates by role and name only; never asserts.
 */
export class ExtensionSidebarChatPageObject {
  readonly messageField: Locator;
  readonly sendButton: Locator;
  readonly stopButton: Locator;
  /** One per finished answer ("Save as note" shows under each). */
  readonly finishedAnswers: Locator;
  readonly messages: Locator;
  readonly errorAlert: Locator;
  /** The overlay that asks an account without an AI provider to connect one. */
  readonly connectAiPrompt: Locator;

  constructor(readonly inPage: Locator) {
    this.messageField = inPage
      .getByRole("textbox", { name: "Chat message", exact: true })
      .last();
    this.sendButton = inPage.getByRole("button", {
      name: "Send",
      exact: true,
    });
    this.stopButton = inPage.getByRole("button", {
      name: "Stop generating",
      exact: true,
    });
    this.finishedAnswers = inPage.getByRole("button", {
      name: "Save as note",
      exact: true,
    });
    this.messages = inPage.getByRole("article");
    this.errorAlert = inPage.getByRole("alert");
    this.connectAiPrompt = inPage.getByText(/connect your AI/i);
  }

  /**
   * Records each painted frame that shows the chat, from now on. The composer
   * has its distance from the top and the bottom of the chat.
   */
  async watchFrames(browser: Browser): Promise<{
    stop(): Promise<ChatFrame[]>;
  }> {
    await browser.evaluate((hostSelector) => {
      const frames: ChatFrame[] = [];
      let firstComposer: Element | undefined;
      const isShown = (element: Element) =>
        element.checkVisibility({ visibilityProperty: true }) &&
        element.getBoundingClientRect().height > 0;
      const record = () => {
        const shadow = document.querySelector(hostSelector)?.shadowRoot;
        const chat = shadow?.querySelector("[data-memex-t3-chat]");
        if (shadow && chat && isShown(chat)) {
          const area = chat.getBoundingClientRect();
          // The floating panel grows a little while it fades in.
          const scale = area.height / (chat as HTMLElement).offsetHeight;
          const composer = [
            ...shadow.querySelectorAll(
              '[role="textbox"][aria-label="Chat message"][contenteditable="true"]',
            ),
          ].findLast(isShown);
          firstComposer ??= composer;
          const rect = composer?.getBoundingClientRect();
          const question = [
            ...shadow.querySelectorAll('[data-message-role="user"]'),
          ].find(isShown);
          frames.push({
            questionText: question?.textContent?.trim() ?? null,
            isFirstComposer: composer != null && composer === firstComposer,
            composerText: composer?.textContent?.trim() ?? null,
            fromTop: rect ? (rect.top - area.top) / scale : null,
            fromBottom: rect ? (area.bottom - rect.bottom) / scale : null,
          });
        }
        request = requestAnimationFrame(record);
      };
      let request = requestAnimationFrame(record);
      (window as unknown as ChatFrameWindow).stopChatFrames = () => {
        cancelAnimationFrame(request);
        return frames;
      };
      return null;
    }, IN_PAGE_UI_HOST_SELECTOR);
    return {
      stop: () =>
        browser.evaluate(() =>
          (window as unknown as ChatFrameWindow).stopChatFrames(),
        ),
    };
  }

  /** Types into the composer and sends. */
  async ask(text: string): Promise<void> {
    await this.messageField.tap();
    await this.messageField.pressSequentially(text);
    await this.sendButton.tap();
  }

  /**
   * Waits until the chat shows `count` finished answers, or fails fast if
   * the chat shows an error alert instead (live provider).
   */
  async waitForFinishedAnswers(
    count: number,
    timeoutMs = 150_000,
  ): Promise<void> {
    await this.finishedAnswers
      .nth(count - 1)
      .or(this.errorAlert)
      .first()
      .waitFor({ state: "visible", timeout: timeoutMs });
    if (await this.errorAlert.first().isVisible()) {
      const messages = (await this.errorAlert.allTextContents())
        .map((text) => text.trim())
        .filter(Boolean);
      throw new Error(
        `Sidebar chat showed an error while waiting for answer ${count}: ${messages.join(" | ") || "(empty alert)"}`,
      );
    }
  }
  /** The chat's "History" button (opens the list of chats). */
  get historyButton(): Locator {
    return this.inPage
      .getByRole("button", { name: "History", exact: true })
      .first();
  }

  get emptyPageHistory(): Locator {
    return this.inPage.getByText("No chats from this page yet", {
      exact: true,
    });
  }

  get allChatsButton(): Locator {
    return this.inPage.getByRole("button", { name: "All chats", exact: true });
  }

  /**
   * A chat in the history list: rows are named "<source> <title> <time>",
   * where the source is the page the chat is about. The open chat's row is
   * disabled, so only other chats match; the newest comes first.
   */
  historyThread(source: string, title: string): Locator {
    const escape = (text: string) =>
      text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return this.inPage
      .getByRole("button", {
        name: new RegExp(`^${escape(source)} ${escape(title)}`),
        disabled: false,
      })
      .first();
  }

  /**
   * A citation in an answer, by the start of the cited passage: its chip
   * is named "Reference <n>: <passage>".
   */
  reference(passageStart: string): Locator {
    const escaped = passageStart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return this.inPage
      .getByRole("button", {
        name: new RegExp(`^Reference \\d+: ${escaped}`),
      })
      .first();
  }

  /** A citation in an answer by its number: "Reference <n>: …". */
  referenceNumber(n: number): Locator {
    return this.inPage
      .getByRole("button", { name: new RegExp(`^Reference ${n}: `) })
      .first();
  }

  /** The thread's list of messages ("Chat messages"). */
  get chatLog(): Locator {
    return this.inPage.getByLabel("Chat messages", { exact: true });
  }

  /**
   * The sent user messages, oldest first: each shows its text in a "Chat
   * message" editor inside the thread (answers render as plain text; the
   * composer sits below the thread).
   */
  get userMessages(): Locator {
    return this.chatLog.getByRole("textbox", {
      name: "Chat message",
      exact: true,
    });
  }

  /** "Edit message" of the n-th (0-based) sent user message. */
  editMessage(index: number): Locator {
    return this.chatLog
      .getByRole("button", { name: "Edit message", exact: true })
      .nth(index);
  }

  /**
   * A reference chip inside an editor, by (part of) its name: chips are
   * buttons named "Open <kind>: <label>".
   */
  referenceIn(field: Locator, label: string): Locator {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return field
      .getByRole("button", {
        name: new RegExp(`^Open [^:]+: .*${escaped}`),
      })
      .first();
  }

  /**
   * Every chat editor holding `text`: sent messages and the composer. (The
   * composer hides while an instant ask runs, so it is matched only when
   * it shows.)
   */
  chatEditorsWithText(text: string): Locator {
    return this.inPage
      .getByRole("textbox", { name: "Chat message", exact: true })
      .filter({ hasText: text });
  }

  /** Asks before a new chat drops text that was not sent. */
  get discardDraft(): Locator {
    return this.inPage.getByRole("button", { name: "Discard", exact: true });
  }

  get deletedReferences(): Locator {
    return this.inPage.getByLabel(/\(deleted\)$|^Deleted /);
  }

  /** The alert a failed send shows ("Could not send message"). */
  get sendFailedAlert(): Locator {
    return this.inPage
      .getByRole("alert")
      .filter({ hasText: "Could not send message" });
  }

  /** Sends what the composer already holds (no typing). */
  async send(): Promise<void> {
    await this.sendButton.tap();
  }

  /** Opens a citation: clicks its chip. */
  async openReference(passageStart: string): Promise<void> {
    await this.reference(passageStart).click();
  }
}
