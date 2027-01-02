import { Effect } from "effect";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { startWebExtensionRpcCallAttempt } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import {
  createSiteShellUpgrade,
  type SiteShellUpgradeSteps,
} from "./site-shell-upgrade";

afterEach(() => {
  vi.unstubAllGlobals();
});

function setupUpgrade() {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const document = new EventTarget();
  Object.assign(document, { getSelection: () => null });
  vi.stubGlobal("document", document);
  vi.stubGlobal("location", { href: "https://www.reddit.com/" });
  Object.assign(target, {
    location: { href: "https://www.reddit.com/" },
    getSelection: () => null,
  });
  const { runtime } = installFakeChromeRuntime();
  const shellEvents = new EventEmitter<ExtUIEvent>();
  const starts: {
    steps: SiteShellUpgradeSteps;
    finish(): void;
    fail(error: Error): void;
  }[] = [];
  const deps = {
    restartShell: vi.fn(),
    dispose: vi.fn(),
    reportError: vi.fn(),
  };
  const upgrade = createSiteShellUpgrade({
    ...deps,
    runtime: runtime as never,
    isConnected: () => true,
    getShell: () =>
      ({
        events: shellEvents,
        setSaveNotificationInteraction: () => {},
        showPageAsSaved: () => {},
        state: { user: null },
      }) as never,
    createToolbar: () => Promise.reject(new Error("No text is selected")),
    attachFullUi: (steps) =>
      Effect.tryPromise({
        try: () =>
          new Promise<void>((finish, fail) => {
            starts.push({ steps, finish, fail });
          }),
        catch: (error) => error,
      }),
  });
  onTestFinished(() => upgrade.stop());
  const events = new EventEmitter<ExtUIEvent>();
  const received: unknown[] = [];
  events.listen((event) => void received.push(event));
  const fullRuntime = {
    openAddCreditsFromReminder: vi.fn(),
    openSaveNotificationTagPicker: vi.fn(),
  };
  return {
    ...deps,
    fullRuntime,
    received,
    runtime,
    starts,
    upgrade,
    showFullUi: () => {
      const [{ steps, finish }] = starts;
      steps.handleStart();
      steps.handleUiReady(
        events,
        fullRuntime as unknown as ContentScriptGlobalUILogic,
      );
      finish();
    },
  };
}

const openSidebar = {
  type: "sidebarOpen",
  tab: "chat",
} as unknown as ExtUIEvent;

it("loads the full UI once, and gives it each waiting action once", () => {
  const { received, showFullUi, starts, upgrade, ...page } = setupUpgrade();
  upgrade.handleFullRuntimeEvent(openSidebar);
  upgrade.handleFullRuntimeEvent({ type: "addMention" } as ExtUIEvent);
  expect(starts).toHaveLength(1);
  expect(upgrade.isReady()).toBe(false);
  showFullUi();
  expect(upgrade.isReady()).toBe(true);
  expect(page.restartShell).not.toHaveBeenCalled();
  expect(received).toEqual([openSidebar, { type: "addMention" }]);
  // The full UI hears the later ones itself.
  upgrade.handleFullRuntimeEvent(openSidebar);
  expect(received).toHaveLength(2);
});

it("keeps the small app when the full UI does not load", async () => {
  const { reportError, restartShell, starts, upgrade } = setupUpgrade();
  const failure = new Error("Failed to fetch");
  upgrade.request("page");
  starts[0].fail(failure);
  await vi.waitFor(() =>
    expect(reportError).toHaveBeenCalledExactlyOnceWith(failure, "cs-load-ui"),
  );
  expect(restartShell).not.toHaveBeenCalled();
  upgrade.request("page");
  expect(starts).toHaveLength(2);
});

it("starts a new small app when the full UI fails after its start", async () => {
  const { reportError, restartShell, starts, upgrade } = setupUpgrade();
  const failure = new Error("The sidebar failed");
  upgrade.request("page");
  starts[0].steps.handleStart();
  starts[0].fail(failure);
  await vi.waitFor(() => expect(restartShell).toHaveBeenCalledTimes(1));
  expect(reportError).toHaveBeenCalledExactlyOnceWith(failure, "cs-load-ui");
});

it("does nothing for a load that ends after the stop", async () => {
  const { dispose, reportError, starts, upgrade } = setupUpgrade();
  upgrade.request("page");
  upgrade.stop();
  starts[0].fail(new Error("Failed to fetch"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reportError).not.toHaveBeenCalled();
  expect(dispose).not.toHaveBeenCalled();
});

it("opens the tag picker of a save in the full UI", () => {
  const { fullRuntime, showFullUi, starts, upgrade } = setupUpgrade();
  upgrade.runInFullLogic((ui) => ui.openSaveNotificationTagPicker());
  expect(starts).toHaveLength(1);
  showFullUi();
  expect(fullRuntime.openSaveNotificationTagPicker).toHaveBeenCalledTimes(1);
  upgrade.runInFullLogic((ui) => ui.openAddCreditsFromReminder());
  expect(fullRuntime.openAddCreditsFromReminder).toHaveBeenCalledTimes(1);
});

it("loads nothing for an event that the full UI only has to hear", () => {
  const { received, showFullUi, starts, upgrade } = setupUpgrade();
  const step = { type: "onboarding_completeSubsteps" } as ExtUIEvent;
  upgrade.handleCarriedEvent(step);
  expect(starts).toHaveLength(0);
  upgrade.request("page");
  showFullUi();
  expect(received).toContainEqual(step);
});

it("tells the full UI about a save while that UI starts", () => {
  const { received, showFullUi, starts, upgrade } = setupUpgrade();
  const saved = {
    type: "showSaveNotification",
    status: "saved",
  } as unknown as ExtUIEvent;
  upgrade.request("page");
  // The small app still shows it.
  upgrade.handleSaveEvent(saved);
  starts[0].steps.handleStart();
  upgrade.handleSaveEvent(saved);
  showFullUi();
  expect(received).toEqual([saved]);
});

it("loads the full UI for a call of the background that the shell cannot answer", () => {
  const { runtime, starts } = setupUpgrade();
  const call = (moduleName: string, methodName: string) =>
    void startWebExtensionRpcCallAttempt({
      request: {
        type: "RPC_REQUEST",
        id: crypto.randomUUID(),
        moduleName,
        methodName,
        args: [],
      },
      attempt: 0,
      tabId: undefined,
      signal: undefined,
      timeoutMs: 0,
      trace: () => {},
      onStreamEnd: () => {},
      onStreamError: () => {},
    }).promise.catch(() => undefined);
  vi.stubGlobal("chrome", { runtime });
  call("lifecycle", "checkLoaded");
  return vi
    .waitFor(() => expect(runtime.onConnect.listenerCount).toBe(1))
    .then(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(starts).toHaveLength(0);
      call("sidebar", "open");
      await vi.waitFor(() => expect(starts).toHaveLength(1));
    });
});

it("tells the full UI which key belongs to each early shortcut", () => {
  const { received, showFullUi, upgrade } = setupUpgrade();
  const highlight = {
    type: "shortcutTriggered",
    shortcutId: "createHighlight",
  } as const;
  const expected: ExtUIEvent[] = [];
  // A later key, which has nothing to do with these shortcuts.
  window.dispatchEvent(new Event("keydown"));
  for (const _press of [1, 2]) {
    const key = { type: "keydown", key: "h" } as KeyboardEvent;
    const press = { type: "standbyInputReplayed", key } as const;
    upgrade.handleCarriedEvent(press);
    upgrade.handleFullRuntimeEvent(highlight);
    expected.push(press, highlight);
  }
  showFullUi();
  expect(received.slice(-4)).toEqual(expected);
});

it("gives the toolbar an early key before its release", () => {
  const { received, starts, upgrade } = setupUpgrade();
  const events = new EventEmitter<ExtUIEvent>();
  events.listen((event) => void received.push(event));
  const [press, release] = ["keydown", "keyup"].map(
    (type) =>
      ({
        type: "standbyInputReplayed",
        key: { type, key: "Alt" } as KeyboardEvent,
      }) as const,
  );
  upgrade.handleCarriedEvent(press);
  upgrade.handleFullRuntimeEvent(openSidebar);
  upgrade.handleCarriedEvent(release);
  starts[0].steps.handleToolbarReady(events);
  expect(received).toEqual([press, release]);
});

it("keeps a newer text selection across a queued savePage shortcut, and restores it for createHighlight", async () => {
  const { Window } = await import("happy-dom");
  const page = new Window({ url: "https://www.reddit.com/" });
  onTestFinished(() => page.happyDOM.close());

  const selectParagraph = (text: string) => {
    const p = page.document.createElement("p");
    p.textContent = text;
    page.document.body.appendChild(p);
    const range = page.document.createRange();
    range.selectNodeContents(p);
    const selection = page.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };

  for (const scenario of [
    { shortcutId: "savePage" as const, expectedSelection: "Newer selection" },
    {
      shortcutId: "createHighlight" as const,
      expectedSelection: "Earlier selection",
    },
  ]) {
    page.document.body.innerHTML = "";
    const setup = setupUpgrade();
    vi.stubGlobal("window", page);
    vi.stubGlobal("document", page.document);
    vi.stubGlobal("location", page.location);
    selectParagraph("Earlier selection");
    setup.upgrade.handleFullRuntimeEvent({
      type: "shortcutTriggered",
      shortcutId: scenario.shortcutId,
    });
    setup.upgrade.handleCarriedEvent({
      type: "standbyInputReplayed",
      key: { type: "keyup", key: "Alt" } as KeyboardEvent,
    });
    selectParagraph("Newer selection");
    setup.showFullUi();
    expect(page.getSelection().toString()).toBe(scenario.expectedSelection);
  }
});
