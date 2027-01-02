// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type {
  ExtUIEvent,
  SidebarPreloadTarget,
} from "@/features/core/live/ui/types";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { followSidebarPreloadIntent } from "./sidebar-preload-intent";
import { PreloadIntentArea } from "./preload-intent-area";
import { useSidebarPreload } from "./use-sidebar-preload";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function createEvents() {
  const events = new EventEmitter<ExtUIEvent>();
  const onRequest = vi.fn();
  events.listen((event) => {
    if (event.type === "sidebarPreloadRequested") onRequest(event);
  });
  return { events, onRequest };
}

function Bar({
  events,
  target,
}: {
  events: EventEmitter<ExtUIEvent>;
  target?: SidebarPreloadTarget;
}) {
  return (
    <div {...useSidebarPreload(events, target)}>
      <button>Summarize</button>
    </div>
  );
}

/** A part of Memex that React renders. */
function renderBar(target?: SidebarPreloadTarget) {
  const { events, onRequest } = createEvents();
  const { unmount } = renderInApp(<Bar events={events} target={target} />);
  const button = screen.getByRole("button");
  return { button, area: button.parentElement!, onRequest, remove: unmount };
}

/** A button that Memex puts between those of the site. */
function addSiteButton(target?: SidebarPreloadTarget) {
  const { events, onRequest } = createEvents();
  const button = document.createElement("button");
  document.body.append(button);
  const lifetime = new AbortController();
  followSidebarPreloadIntent(button, () => events, lifetime.signal, target);
  return { button, area: button, onRequest, remove: () => lifetime.abort() };
}

for (const [name, setup] of [
  ["a bar", renderBar],
  ["a site button", addSiteButton],
] as const) {
  it(`${name} loads nothing for a pointer that leaves before 150 ms`, () => {
    const { area, onRequest } = setup();
    fireEvent.pointerEnter(area);
    vi.advanceTimersByTime(149);
    fireEvent.pointerLeave(area);
    vi.advanceTimersByTime(1000);
    expect(onRequest).not.toHaveBeenCalled();
  });

  it(`${name} loads the sidebar when the pointer rests on it`, () => {
    const { area, onRequest } = setup();
    fireEvent.pointerEnter(area);
    vi.advanceTimersByTime(149);
    expect(onRequest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRequest).toHaveBeenCalledTimes(1);
  });

  it(`${name} loads the sidebar at once on a press and on the focus`, () => {
    const { button, onRequest } = setup();
    fireEvent.pointerDown(button);
    expect(onRequest).toHaveBeenCalledTimes(1);
    fireEvent.focusIn(button);
    expect(onRequest).toHaveBeenCalledTimes(2);
  });

  it(`${name} loads nothing after it left the page`, async () => {
    const { area, onRequest, remove } = setup();
    fireEvent.pointerEnter(area);
    remove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onRequest).not.toHaveBeenCalled();
  });

  it(`${name} names the part of the sidebar that it opens`, () => {
    for (const [target, event] of [
      [undefined, { type: "sidebarPreloadRequested" }],
      ["notes", { type: "sidebarPreloadRequested", target: "notes" }],
    ] as const) {
      const { button, onRequest, remove } = setup(target);
      fireEvent.pointerDown(button);
      expect(onRequest.mock.calls).toEqual([[event]]);
      remove();
      button.remove();
    }
  });
}

it("loads the code of a button only while the button has some", () => {
  const onPreload = vi.fn();
  const area = (isDisabled: boolean) => (
    <PreloadIntentArea onPreload={isDisabled ? undefined : onPreload}>
      <button>Notes</button>
    </PreloadIntentArea>
  );
  const { rerender } = renderInApp(area(true));
  fireEvent.focusIn(screen.getByRole("button"));
  expect(onPreload).not.toHaveBeenCalled();
  rerender(area(false));
  fireEvent.focusIn(screen.getByRole("button"));
  expect(onPreload).toHaveBeenCalledOnce();
});
