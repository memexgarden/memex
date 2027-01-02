// @vitest-environment happy-dom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { KeyboardShortcut } from "@app/common/features/users/types";
import type { ShortcutBindingOptions } from "../types";
import { KeyboardShortcutsService } from "./keyboard-shortcuts-service";

const ALT_M: KeyboardShortcut = ["alt", "m"];

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function startService(platform = "Win32") {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  const service = new KeyboardShortcutsService({ document });
  onTestFinished(() => service.cleanup());
  await service.initialize();
  return service;
}

function sendKey(
  type: "keydown" | "keyup",
  code: string,
  {
    isTrusted = true,
    target = window,
    ...init
  }: KeyboardEventInit & { isTrusted?: boolean; target?: EventTarget } = {},
): KeyboardEvent {
  const event = new KeyboardEvent(type, {
    code,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  Object.defineProperty(event, "isTrusted", { value: isTrusted });
  target.dispatchEvent(event);
  return event;
}

/** "+KeyM" presses a key and "-KeyM" releases it. */
function play(keys: string): void {
  for (const key of keys.split(" ")) {
    sendKey(key.startsWith("+") ? "keydown" : "keyup", key.slice(1));
  }
}

async function countRuns(
  keys: string,
  {
    shortcut = ALT_M,
    options,
    platform,
  }: {
    shortcut?: KeyboardShortcut;
    options?: ShortcutBindingOptions;
    platform?: string;
  } = {},
): Promise<number> {
  const service = await startService(platform);
  let count = 0;
  service.bindShortcut(shortcut, () => (count += 1), options);
  play(keys);
  return count;
}

describe("the keys that run a shortcut", () => {
  it.each([
    { name: "left Alt", keys: "+AltLeft +KeyM", runs: 1 },
    { name: "right Alt", keys: "+AltRight +KeyM", runs: 1 },
    { name: "the modifier last", keys: "+KeyM +AltLeft", runs: 1 },
    { name: "both Alt keys", keys: "+AltLeft +AltRight +KeyM", runs: 0 },
    { name: "AltGr on Windows", keys: "+ControlLeft +AltRight +KeyM", runs: 0 },
    { name: "another key also down", keys: "+KeyK +AltLeft +KeyM", runs: 0 },
    { name: "Shift also down", keys: "+ShiftLeft +AltLeft +KeyM", runs: 0 },
    {
      name: "the key twice while Alt stays down",
      keys: "+AltLeft +KeyM -KeyM +KeyM",
      runs: 2,
    },
    {
      name: "another key after the shortcut",
      keys: "+AltLeft +KeyM +KeyK -KeyK",
      runs: 1,
    },
  ])("$name: $runs", async ({ keys, runs }) => {
    expect(await countRuns(keys)).toBe(runs);
  });

  it("runs a stored pair of two plain keys", async () => {
    expect(await countRuns("+KeyK +KeyL", { shortcut: ["k", "l"] })).toBe(1);
  });

  it("uses the physical key, not its label", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    sendKey("keydown", "AltLeft");
    sendKey("keydown", "Semicolon", { key: "m" });
    sendKey("keyup", "Semicolon", { key: "m" });
    expect(run).not.toHaveBeenCalled();
    sendKey("keydown", "KeyM", { key: "," });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { platform: "Win32", keys: "+ControlLeft +KeyM", runs: 1 },
    { platform: "Win32", keys: "+MetaLeft +KeyM", runs: 0 },
    { platform: "MacIntel", keys: "+ControlLeft +KeyM", runs: 0 },
    { platform: "MacIntel", keys: "+MetaLeft +KeyM", runs: 1 },
    { platform: "MacIntel", keys: "+MetaRight +KeyM", runs: 1 },
  ])("cmd on $platform with $keys: $runs", async (test) => {
    const { keys, platform, runs } = test;
    expect(await countRuns(keys, { platform, shortcut: ["cmd", "m"] })).toBe(
      runs,
    );
  });

  it("ignores a stored key name that it does not know", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(["alt", "unknown"], run);
    service.bindShortcut(ALT_M, run);

    play("+AltLeft +KeyU -KeyU");
    expect(run).not.toHaveBeenCalled();
    play("+KeyM");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("also runs with Shift when the binding allows it", async () => {
    const service = await startService();
    const shifts: (boolean | undefined)[] = [];
    service.bindShortcut(ALT_M, (event) => shifts.push(event?.shiftKey), {
      allowShiftModifier: true,
    });

    sendKey("keydown", "AltLeft");
    sendKey("keydown", "KeyM");
    // Shift while both stay down makes the second combo complete.
    sendKey("keydown", "ShiftLeft", { shiftKey: true });

    expect(shifts).toEqual([false, true]);
  });
});

describe("keys that stay down", () => {
  it("ignores the repeats of a held key and leaves them to the page", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    play("+AltLeft +KeyM");
    const repeat = sendKey("keydown", "KeyM", { repeat: true });

    expect(run).toHaveBeenCalledTimes(1);
    expect(repeat.defaultPrevented).toBe(false);
  });

  it("counts a key without a keyup as down until its next keyup", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    play("+KeyC +AltLeft +KeyM -KeyM -AltLeft");
    expect(run).not.toHaveBeenCalled();
    play("+KeyC -KeyC +AltLeft +KeyM");
    expect(run).toHaveBeenCalledTimes(1);
  });

  // macOS sends no keyup for a key that is released while Cmd is down.
  it.each([
    { name: "Cmd+C", keys: "+MetaLeft +KeyC -MetaLeft", runs: 1 },
    {
      name: "Cmd+C and Cmd+V in one hold of Cmd",
      keys: "+MetaLeft +KeyC +KeyV -MetaLeft",
      runs: 1,
    },
    {
      name: "Cmd before Alt goes up",
      keys: "+MetaLeft +KeyC +AltLeft -MetaLeft -AltLeft",
      runs: 1,
    },
    {
      name: "Cmd+Shift+C with Shift still down",
      keys: "+ShiftLeft +MetaLeft +KeyC -MetaLeft",
      runs: 0,
    },
  ])("runs alt+m $runs times after $name on a Mac", async ({ keys, runs }) => {
    expect(
      await countRuns(`${keys} +AltLeft +KeyM`, { platform: "MacIntel" }),
    ).toBe(runs);
  });

  it("runs after Cmd+Tab on a Mac", async () => {
    const service = await startService("MacIntel");
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    play("+MetaLeft +Tab");
    window.dispatchEvent(new Event("blur"));
    play("-MetaLeft +AltLeft +KeyM");

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs a Cmd shortcut for each press while Cmd stays down", async () => {
    const keys = "+MetaLeft +KeyC +KeyM +KeyM";
    expect(
      await countRuns(keys, { platform: "MacIntel", shortcut: ["cmd", "m"] }),
    ).toBe(2);
  });

  it("does not run for a key that is still down after Cmd goes up", async () => {
    const service = await startService("MacIntel");
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    play("+MetaLeft +KeyM -MetaLeft +AltLeft");
    sendKey("keydown", "KeyM", { repeat: true });

    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a blur", leave: () => window.dispatchEvent(new Event("blur")) },
    {
      name: "a pagehide",
      leave: () => window.dispatchEvent(new Event("pagehide")),
    },
    {
      name: "a hidden page",
      leave: () => {
        const state = vi
          .spyOn(document, "visibilityState", "get")
          .mockReturnValue("hidden");
        document.dispatchEvent(
          new Event("visibilitychange", { bubbles: true }),
        );
        state.mockRestore();
      },
    },
  ])("forgets the held keys after $name", async ({ leave }) => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    play("+KeyC");
    leave();
    play("+AltLeft +KeyM");

    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("the events of the page", () => {
  it("does not run for a key that a script sends", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    sendKey("keydown", "AltLeft", { isTrusted: false });
    const event = sendKey("keydown", "KeyM", { isTrusted: false });
    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);

    // The key of the script counts as down.
    sendKey("keyup", "KeyM", { isTrusted: false });
    sendKey("keydown", "KeyM");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs after a script sent a key event without a code", async () => {
    const service = await startService("MacIntel");
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);

    // Tools that fill in forms send such events.
    window.dispatchEvent(new Event("keydown"));
    window.dispatchEvent(new Event("keyup"));
    play("+AltLeft +KeyM");

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("prevents only the key that runs a shortcut", async () => {
    const service = await startService();
    service.bindShortcut(ALT_M, () => {});

    expect(sendKey("keydown", "AltLeft").defaultPrevented).toBe(false);
    expect(sendKey("keydown", "KeyM").defaultPrevented).toBe(true);
    expect(sendKey("keyup", "KeyM").defaultPrevented).toBe(false);
  });

  it("runs before a listener of the document that stops the event", async () => {
    const service = await startService();
    const order: string[] = [];
    service.bindShortcut(ALT_M, () => order.push("shortcut"));
    const stop = (event: Event) => {
      order.push(`page ${(event as KeyboardEvent).code}`);
      event.stopImmediatePropagation();
    };
    document.addEventListener("keydown", stop, true);
    onTestFinished(() => document.removeEventListener("keydown", stop, true));

    sendKey("keydown", "AltLeft", { target: document.body });
    sendKey("keydown", "KeyM", { target: document.body });

    expect(order).toEqual(["page AltLeft", "shortcut", "page KeyM"]);
  });

  it("does not run a Cmd shortcut in a text field on a Mac", async () => {
    const service = await startService("MacIntel");
    const run = vi.fn();
    service.bindShortcut(["cmd", "m"], run);
    const target = document.createElement("input");
    document.body.append(target);
    target.focus();

    sendKey("keydown", "MetaLeft", { target });
    const event = sendKey("keydown", "KeyM", { target });

    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("does not run in a text field", async () => {
    const service = await startService();
    const run = vi.fn();
    service.bindShortcut(ALT_M, run);
    const target = document.createElement("textarea");
    document.body.append(target);
    target.focus();

    sendKey("keydown", "AltLeft", { target });
    const event = sendKey("keydown", "KeyM", { target });

    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("two bindings on one combo", () => {
  it("runs both in the order of binding and unbinds both", async () => {
    const service = await startService();
    const order: string[] = [];
    service.bindShortcut(ALT_M, () => order.push("first"));
    service.bindShortcut(ALT_M, () => order.push("second"));

    play("+AltLeft +KeyM -KeyM");
    expect(order).toEqual(["first", "second"]);
    service.unbindShortcut(ALT_M);
    play("+KeyM");
    expect(order).toEqual(["first", "second"]);
  });

  it("keeps only the last one from before the start", async () => {
    const service = await startService();
    await service.cleanup();
    const order: string[] = [];
    service.bindShortcut(ALT_M, () => order.push("first"));
    service.bindShortcut(ALT_M, () => order.push("second"));
    await service.initialize();

    play("+AltLeft +KeyM");

    expect(order).toEqual(["second"]);
  });

  it("applies a change of the bindings from the next key on", async () => {
    const service = await startService();
    const order: string[] = [];
    service.bindShortcut(ALT_M, () => {
      order.push("first");
      service.unbindShortcut(ALT_M);
      service.bindShortcut(ALT_M, () => order.push("new"));
    });
    service.bindShortcut(ALT_M, () => order.push("second"));

    play("+AltLeft +KeyM -KeyM");
    expect(order).toEqual(["first", "second"]);
    play("+KeyM");
    expect(order).toEqual(["first", "second", "new"]);
  });
});
