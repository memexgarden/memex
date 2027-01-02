// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { mapUserTimedSelectorContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import {
  addDesktopPlayer,
  clearDocument,
  createInjection,
  startWithPlayer,
  USER_ID,
  VIDEO_ID,
} from "./test-youtube-injection";

afterEach(clearDocument);

it("adds the note of a press that came before the account, at the time of the press", async () => {
  addDesktopPlayer();
  const injection = createInjection();
  const { logic, player } = injection;
  injection.setGlobalState({ loadState: "running", user: null });
  await startWithPlayer(injection);
  player!.media.currentTime = 42;

  const press = logic.addNoteFromRange();
  await new Promise((resolve) => setTimeout(resolve, 0));
  player!.media.currentTime = 43;
  injection.setGlobalState({ loadState: "success", user: { id: USER_ID } });
  await press;

  const selectorId = await mapUserTimedSelectorContentIdDeterministic({
    externalId: VIDEO_ID,
    selectorType: "media_range",
    startTime: 42,
  });
  expect(injection.eventsOfType("showError")).toEqual([]);
  expect(injection.eventsOfType("sidebarOpen")).toMatchObject([
    {
      initEditor: {
        "memex-reference": { contentId: selectorId },
      },
    },
  ]);
  await logic.cleanup();
});

it("adds no note when the page leaves before the account is there", async () => {
  addDesktopPlayer();
  const injection = createInjection();
  injection.setGlobalState({ loadState: "running", user: null });
  await startWithPlayer(injection);

  const press = injection.logic.addNoteFromRange();
  await injection.logic.cleanup();
  await press;

  expect(injection.eventsOfType("showError")).toEqual([]);
  expect(injection.eventsOfType("sidebarOpen")).toEqual([]);
});
