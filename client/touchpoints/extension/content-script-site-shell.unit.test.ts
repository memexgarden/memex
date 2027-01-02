import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import {
  moveToCorner,
  pressAlt,
  selectText,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { SHELL_HOST, setupShellPage } from "./test-site-shell-page";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

const page = globalThis as Partial<
  Record<"__memex_cleanup", () => void> &
    Record<"__memex_content_script_running", boolean>
>;

/** The full Logic that the small app asks after it attached. */
const createFullLogic = () => ({
  getExternalCurrentPage: () => null,
  registerOverlay: vi.fn(),
  saveCurrentPage: vi.fn(async () => {}),
});

it("stays on the page when the full UI attaches, and gives it the waiting action", async () => {
  const shell = await setupShellPage();
  const { attachments, handle } = shell;
  expect(page.__memex_content_script_running).toBe(true);
  expect(shell.handleUiReady).toHaveBeenCalledTimes(1);
  const cleanup = page.__memex_cleanup;
  const trigger = await shell.findTrigger();
  const host = document.querySelector(SHELL_HOST);
  const container = host?.shadowRoot?.querySelector(
    "#memex-in-page-ui-container",
  );
  expect(attachments).toHaveLength(0);

  trigger.click();
  await vi.waitFor(() => expect(attachments).toHaveLength(1));
  const [{ attachment, finish }] = attachments;
  const received: ExtUIEvent[] = [];
  attachment.app.events.listen((event) => void received.push(event));
  attachment.handleStart();
  await Effect.runPromise(attachment.app.takeOver());
  attachment.handleUiMounted();
  // The click waits until the full UI can handle it.
  expect(received).toEqual([]);
  expect(attachment.trigger.isRevealed()).toBe(true);

  const full = createFullLogic();
  attachment.handleUiReady(full as unknown as ContentScriptGlobalUILogic);
  finish();
  await vi.waitFor(() =>
    expect(received).toMatchObject([{ type: "sidebarOpen", mode: "ribbon" }]),
  );
  // The corner button of the full UI replaces this one, and nothing else goes.
  await vi.waitFor(() => expect(trigger.isConnected).toBe(false));
  expect(document.querySelector(SHELL_HOST)).toBe(host);
  expect(container?.isConnected).toBe(true);
  expect(page.__memex_content_script_running).toBe(true);
  expect(page.__memex_cleanup).toBe(cleanup);

  // Both hear a later event once.
  attachment.app.events.emitDetached({ type: "addMention" } as ExtUIEvent);
  await vi.waitFor(() => expect(received).toHaveLength(2));

  const takeFullUiAway = vi.fn();
  attachment.addCleanup(takeFullUiAway);
  handle.dispose();
  expect(shell.countHosts()).toBe(0);
  expect(attachment.signal.aborted).toBe(true);
  await vi.waitFor(() => expect(takeFullUiAway).toHaveBeenCalledTimes(1));
  expect(page.__memex_cleanup).toBeUndefined();
});

it("draws its buttons again when the full UI fails after its start", async () => {
  const shell = await setupShellPage();
  (await shell.findTrigger()).click();
  await vi.waitFor(() => expect(shell.attachments).toHaveLength(1));
  const [{ attachment, fail }] = shell.attachments;
  attachment.handleStart();
  await Effect.runPromise(attachment.app.takeOver());
  await withExpectedConsoleCalls({
    expectations: [{ method: "error", messageIncludes: "", maxCalls: 5 }],
    run: async () => {
      fail(new Error("The sidebar failed"));
      await vi.waitFor(() => expect(attachment.signal.aborted).toBe(true));
    },
  });
  expect(shell.countHosts()).toBe(1);
  (await shell.findTrigger()).click();
  await vi.waitFor(() => expect(shell.attachments).toHaveLength(2));
});

it("leaves an address on which Memex does not run", async () => {
  const shell = await setupShellPage();
  await shell.findTrigger();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("https://x.com/i/oauth2/authorize");
  const [[events]] = shell.handleUiReady.mock.calls;
  events.emitDetached({ type: "page_urlChanged", url: window.location.href });
  await vi.waitFor(() =>
    expect(shell.onBlockedAddress).toHaveBeenCalledTimes(1),
  );
  expect(shell.countHosts()).toBe(0);
  expect(page.__memex_cleanup).toBeUndefined();
});

it("loads code when a button of the site gets the pointer, and stays", async () => {
  const shell = await setupShellPage();
  const button = await shell.findTrigger();
  expect(shell.loadFullUi).not.toHaveBeenCalled();
  window.dispatchEvent(
    new MouseEvent("mousemove", {
      clientX: window.innerWidth - 5,
      clientY: window.innerHeight - 5,
    }),
  );
  await vi.waitFor(() => expect(shell.loadFullUi).toHaveBeenCalledTimes(1));
  expect(shell.attachments).toHaveLength(0);
  expect(button.isConnected).toBe(true);
});

it("loads code when the keyboard moves the focus to the corner button", async () => {
  const shell = await setupShellPage();
  const button = await shell.findTrigger();
  expect(shell.loadFullUi).not.toHaveBeenCalled();
  button.focus();
  await vi.waitFor(() => expect(shell.loadFullUi).toHaveBeenCalledTimes(1));
  expect(shell.attachments).toHaveLength(0);
});

it("keeps its buttons when the full UI cannot load, and tries again", async () => {
  const shell = await setupShellPage();
  const trigger = await shell.findTrigger();
  await withExpectedConsoleCalls({
    expectations: [{ method: "error", messageIncludes: "", maxCalls: 5 }],
    run: async () => {
      shell.loadFullUi.mockRejectedValueOnce(new Error("Failed to fetch"));
      trigger.click();
      await vi.waitFor(() => expect(shell.loadFullUi).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  });
  expect(shell.attachments).toHaveLength(0);
  expect(trigger.isConnected).toBe(true);
  trigger.click();
  await vi.waitFor(() => expect(shell.attachments).toHaveLength(1));
});

it("leaves nothing on the page after its end", async () => {
  const shell = await setupShellPage();
  await shell.findTrigger();
  shell.handle.dispose();
  expect(shell.countHosts()).toBe(0);
  expect(page.__memex_cleanup).toBeUndefined();
  expect(page.__memex_content_script_running).toBeUndefined();
  expect(shell.attachments).toHaveLength(0);
});

it("leaves the page when the extension is removed", async () => {
  const shell = await setupShellPage();
  shell.modules.settings.events.emitDetached({ type: "uninstall" });
  await vi.waitFor(() => expect(shell.countHosts()).toBe(0));
  expect(page.__memex_content_script_running).toBeUndefined();
});

it("runs a shortcut that comes while the code of the shell loads", async () => {
  const { attachments } = await setupShellPage({
    // Only a video page starts the shell before a use.
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    whileLoading: () => pressAlt("N"),
  });
  await vi.waitFor(() => expect(attachments).toHaveLength(1));
  const [{ attachment }] = attachments;
  const received: ExtUIEvent[] = [];
  attachment.app.events.listen((event) => void received.push(event));
  attachment.handleUiReady(
    createFullLogic() as unknown as ContentScriptGlobalUILogic,
  );
  expect(received.filter(({ type }) => type === "shortcutTriggered")).toEqual([
    { type: "shortcutTriggered", shortcutId: "showNotes" },
  ]);
});

describe("on a page where the standby waits for a use", () => {
  const TOOLBAR_HOST = "#memex-in-page-standby-toolbar-host";

  it("keeps the toolbar of selected text until the full UI has its own", async () => {
    let toolbar: Element | null = null;
    const { attachments } = await setupShellPage({
      prepare: async () => {
        // The first load of this code can take longer than the shell waits.
        await import("./content-script-toolbar");
        selectText();
      },
      whileLoading: () => {
        toolbar = document.querySelector(TOOLBAR_HOST);
      },
    });
    expect(toolbar).toBeTruthy();
    // The selection still rests, so the full UI loads after the shell.
    await vi.waitFor(() => expect(attachments).toHaveLength(1));
    expect(document.querySelectorAll(TOOLBAR_HOST)).toHaveLength(1);
    expect(document.querySelector(TOOLBAR_HOST)).toBe(toolbar);

    const [{ attachment }] = attachments;
    attachment.handleToolbarReady();
    attachment.handleUiReady(
      createFullLogic() as unknown as ContentScriptGlobalUILogic,
    );
    expect(document.querySelector(TOOLBAR_HOST)).toBe(toolbar);
    attachment.handleToolbarShown();
    expect(document.querySelector(TOOLBAR_HOST)).toBeNull();
  });

  it("shows the corner button to a pointer that waits there", async () => {
    const { findTrigger, loadFullUi } = await setupShellPage({
      prepare: async () => {
        setTimeout(moveToCorner, 100);
      },
      whileLoading: () => {},
    });
    const trigger = await findTrigger();
    expect(trigger.closest(".fixed")?.className).not.toContain(
      "pointer-events-none",
    );
    await vi.waitFor(() => expect(loadFullUi).toHaveBeenCalled());
  });
});

it("handles what waited in the standby at once", async () => {
  const { attachments } = await setupShellPage({
    replay: (events) =>
      events.emitDetached({
        type: "shortcutTriggered",
        shortcutId: "showNotes",
      }),
  });
  await vi.waitFor(() => expect(attachments).toHaveLength(1));
});

it("reports an error of the page as a minor one", async () => {
  const shell = await setupShellPage();
  const send = vi.spyOn(chrome.runtime, "sendMessage");
  window.dispatchEvent(new Event("error"));
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      moduleName: "errorHandling",
      args: [
        expect.objectContaining({
          options: { context: "cs-global-error", errorClass: "green" },
        }),
      ],
    }),
  );
  shell.handle.dispose();
});
