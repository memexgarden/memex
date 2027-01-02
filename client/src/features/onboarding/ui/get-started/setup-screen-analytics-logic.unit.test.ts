import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { expect, onTestFinished, test } from "vitest";
import { SetupScreenAnalyticsLogic } from "./setup-screen-analytics-logic";

test("records each setup screen once, and none when the page leaves", async () => {
  const events: ProductAnalyticsEvent[] = [];
  const logic = new SetupScreenAnalyticsLogic({
    bgModules: {
      productAnalytics: {
        track: async (event: ProductAnalyticsEvent) => void events.push(event),
      },
    } as unknown as ConstructorParameters<
      typeof SetupScreenAnalyticsLogic
    >[0]["bgModules"],
    initialInputs: { screen: "agents" },
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  logic.receiveInputs({ screen: "agents" });
  logic.receiveInputs({ screen: "browser-extension" });
  logic.receiveInputs({ screen: null });
  expect(events).toEqual([
    { name: "setup_screen_viewed", screen: "agents" },
    { name: "setup_screen_viewed", screen: "browser-extension" },
  ]);
});
