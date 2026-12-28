import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { expect, onTestFinished, test } from "vitest";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import type { OnboardingBackgroundEvent } from "@/features/onboarding/logic/types";
import type { PageInteractionsEvent } from "@/features/page-interactions/logic/types";
import { UsageEventsBackgroundLogic } from "./usage-events-background-logic";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const secondsAgo = (seconds: number) =>
  new Date(NOW - seconds * 1000).toISOString();

async function setup(isFirstPageAfterInstall = false) {
  const tracked: ProductAnalyticsEvent[] = [];
  const pageInteractions = new EventEmitter<PageInteractionsEvent>();
  const errorHandling = new EventEmitter<ErrorHandlingBackgroundEvent>();
  const onboarding = new EventEmitter<OnboardingBackgroundEvent>();
  const logic = new UsageEventsBackgroundLogic({
    pageInteractions: { events: pageInteractions },
    errorHandling: { events: errorHandling },
    onboarding: { events: onboarding },
    isFirstPageAfterInstall,
    track: (event) => void tracked.push(event),
    now: () => NOW,
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const finishSteps = (progress: Record<string, string>) =>
    onboarding.emit({
      onboardingPath: { progress },
    } as unknown as OnboardingBackgroundEvent);
  return { tracked, pageInteractions, errorHandling, finishSteps };
}

test("counts each new step of the setup once, and none from an earlier visit", async () => {
  const { tracked, finishSteps } = await setup();
  const progress = {
    "save-page": secondsAgo(3_600),
    questionnaire: secondsAgo(2),
  };
  await finishSteps(progress);
  await finishSteps({ ...progress, "tag-page": secondsAgo(1) });
  expect(tracked).toEqual([
    { name: "setup_finished" },
    { name: "tutorial_step_completed", step: "tag-page" },
  ]);
});

test("a save and an error keep only their type", async () => {
  const { tracked, pageInteractions, errorHandling } = await setup();
  await pageInteractions.emit({
    type: "entityCreated",
    entity: { id: "page-1", type: "web", title: "Sourdough" },
  } as unknown as PageInteractionsEvent);
  await errorHandling.emit({
    type: "captureError",
    error: new Error("Could not save Sourdough"),
    options: { context: "save-page", errorClass: "red" },
  });
  expect(tracked).toEqual([
    { name: "item_saved", content_type: "web" },
    { name: "error_happened", context: "save-page", severity: "red" },
  ]);
});

test("counts an install on the first page after it", async () => {
  expect((await setup(true)).tracked).toEqual([
    { name: "extension_installed" },
  ]);
});
