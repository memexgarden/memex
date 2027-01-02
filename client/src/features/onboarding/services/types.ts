import type { Effect } from "effect";

export interface ExtensionTabsServiceInterface {
  navigate(target: {
    tabId: number;
    url: string;
  }): Effect.Effect<void, unknown>;
  /** Opens a new tab. */
  open(url: string): Effect.Effect<void, unknown>;
}

export interface ContentScriptServiceInterface {
  /** Null when the tab has no document that a script can run in. */
  readDocument(
    tabId: number,
  ): Effect.Effect<
    { documentId: string; hasContentScript: boolean } | null,
    unknown
  >;
  readPdfUrl(tabId: number): Effect.Effect<string | null, unknown>;
  /** Without a document ID, into the document that the tab shows now. */
  inject(target: {
    tabId: number;
    documentId?: string;
  }): Effect.Effect<void, unknown>;
}

export interface ExtensionPermissionPromptServiceInterface {
  /**
   * Asks Chrome when run, not later: Chrome accepts the request only while it
   * handles the click of the user.
   */
  requestPermissions(origins: string[]): Effect.Effect<boolean, unknown>;
  /** Without a tab, into the page that is open beside the prompt window. */
  injectContentScript(tabId: number | null): Effect.Effect<void, unknown>;
  closeWindow(): void;
}
