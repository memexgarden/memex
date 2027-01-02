/**
 * Commands a Memex web app page sends to the browser extension through the
 * extension's static content script. The page writes a request element and
 * dispatches the request event; the content script relays allowlisted
 * commands to the background and answers with a response element and event.
 * The content script relays only on pages whose origin the background
 * confirms as a configured Memex instance, and announces that with the ready
 * element and event.
 */
export const MEMEX_EXTENSION_COMMAND_REQUEST_EVENT =
  "memex-extension-command-request-v1" as const;
export const MEMEX_EXTENSION_COMMAND_RESPONSE_EVENT =
  "memex-extension-command-response-v1" as const;
export const MEMEX_EXTENSION_COMMAND_READY_EVENT =
  "memex-extension-command-ready-v1" as const;
export const MEMEX_EXTENSION_COMMAND_REQUEST_ELEMENT_PREFIX =
  "memex-extension-command-request-" as const;
export const MEMEX_EXTENSION_COMMAND_RESPONSE_ELEMENT_PREFIX =
  "memex-extension-command-response-" as const;
export const MEMEX_EXTENSION_COMMAND_READY_ELEMENT_ID =
  "memex-extension-command-ready" as const;

/** Runtime message from the content script: is my page a configured Memex instance? */
export const MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE =
  "MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK" as const;

export const MEMEX_EXTENSION_COMMAND_REQUEST_MAX_LENGTH = 4_096;

export const MEMEX_EXTENSION_COMMAND_REQUEST_ID_PATTERN = /^[a-f0-9]{32}$/;

export const MEMEX_EXTENSION_COMMANDS = {
  kindleImportStartLogin: "START_KINDLE_IMPORT_LOGIN",
  kindleImportForceSync: "FORCE_KINDLE_IMPORT_SYNC",
  substackImportStart: "START_SUBSTACK_IMPORT",
  openPageAndScrollToSelector: "OPEN_PAGE_AND_SCROLL_TO_SELECTOR",
  openPageWithSidebar: "OPEN_PAGE_WITH_SIDEBAR",
} as const;
