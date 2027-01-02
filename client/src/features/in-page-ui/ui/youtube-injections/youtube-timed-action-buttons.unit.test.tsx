// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import { YoutubeTranscriptButton } from "./youtube-save-and-transcript-buttons";
import {
  YoutubeAddNoteAction,
  YoutubeDesktopSummarizeAction,
} from "./youtube-timed-action-buttons";

afterEach(cleanup);

const shared = {
  events: new EventEmitter<ExtUIEvent>(),
  actionTooltipPortalRoot: undefined,
  logic: {} as YouTubeInjectionLogic,
};

it("shows playback time only on Add Note beside Summarize", () => {
  renderInApp(
    <>
      <YoutubeAddNoteAction
        {...shared}
        label="Add Note"
        isMobile={false}
        isEmbedAddNoteDisabled={false}
        addNoteTooltip="Add a note"
        noteTimestamp="0:01"
      />
      <YoutubeDesktopSummarizeAction
        {...shared}
        summarizeTooltip="Summarize the video"
      />
    </>,
  );
  expect(screen.getByRole("button", { name: /Summarize/ }).textContent).toBe(
    "Summarize",
  );
  expect(
    screen.getByRole("button", { name: /Add Note/ }).textContent,
  ).toContain("0:01");
});

it("each button asks for the code of the part that it opens", () => {
  const events = new EventEmitter<ExtUIEvent>();
  const requests: ExtUIEvent[] = [];
  events.listen((event) => void requests.push(event));
  renderInApp(
    <>
      <YoutubeAddNoteAction
        {...shared}
        events={events}
        label="Add Note"
        isMobile={false}
        isEmbedAddNoteDisabled={false}
        addNoteTooltip="Add a note"
        noteTimestamp="0:01"
      />
      <YoutubeDesktopSummarizeAction
        {...shared}
        events={events}
        summarizeTooltip="Summarize the video"
      />
      <YoutubeTranscriptButton
        events={events}
        variant="ghost"
        isMobileInjection={false}
        logic={shared.logic}
      />
    </>,
  );
  for (const [name, target] of [
    [/Add Note/, "notes"],
    [/Summarize/, "chat"],
    [/Transcript/, "transcript"],
  ] as const) {
    fireEvent.pointerDown(screen.getByRole("button", { name }));
    expect(requests.at(-1)).toEqual({
      type: "sidebarPreloadRequested",
      target,
    });
  }
});
