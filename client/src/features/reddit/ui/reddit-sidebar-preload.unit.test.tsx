// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://www.reddit.com/r/Supplements/" }
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { RedditContentScriptLogic } from "./reddit-content-script-logic";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("loads the sidebar when the pointer rests on the button of a post", async () => {
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  // The structure of a public feed on 2026-12-25.
  const post = document.createElement("shreddit-post");
  post.setAttribute(
    "permalink",
    "/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/",
  );
  const row = document.createElement("div");
  row.dataset.testid = "action-row";
  post.attachShadow({ mode: "open" }).append(row);
  document.body.append(post);

  const events = new EventEmitter<ExtUIEvent>();
  const onRequest = vi.fn();
  events.listen((event) => {
    if (event.type === "sidebarPreloadRequested") onRequest(event);
  });
  const reddit = new RedditContentScriptLogic({
    document,
  } as unknown as ConstructorParameters<typeof RedditContentScriptLogic>[0]);
  await reddit.initialize();
  onTestFinished(() => reddit.cleanup());
  reddit.attachEvents(events, { cacheEntities: vi.fn() });

  const button = await waitFor(() => {
    const container = row.querySelector(".memex-reddit-button-container")!;
    return within(container.shadowRoot as never).getByRole("button", {
      name: "Save to Memex",
    });
  });
  expect(onRequest).not.toHaveBeenCalled();
  fireEvent.pointerEnter(button);
  // The button saves a post, so it opens no view of the sidebar.
  await waitFor(() =>
    expect(onRequest).toHaveBeenCalledExactlyOnceWith({
      type: "sidebarPreloadRequested",
    }),
  );
});
