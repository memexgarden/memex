import { Effect } from "effect";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE } from "@app/common/features/core/utils/social-provider-error-code";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { expect, it, vi } from "vitest";
import { reportFeedSaveFailureEffect } from "./report-feed-save-failure";

async function report(error: unknown, openPricingPage = async () => {}) {
  const reported: ErrorHandlingBackgroundEvent[] = [];
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  events.listen((event) => {
    reported.push(event);
  });
  const requestUpgradeFlow = vi.fn(openPricingPage);
  await Effect.runPromise(
    reportFeedSaveFailureEffect({
      error,
      context: "cs-feed-save",
      upgrade: { source: "feed-save" },
      deps: {
        getServices: () => ({ upgradeFlow: { requestUpgradeFlow } }),
        bgModules: { errorHandling: { events } },
      } as unknown as Parameters<typeof reportFeedSaveFailureEffect>[0]["deps"],
    }),
  );
  return { reported, requestUpgradeFlow };
}

const noCredits = (errorCode: string) =>
  Object.assign(new Error("no credits"), { errorCode });
const captured = (error: Error) => ({
  type: "captureError",
  error,
  options: { context: "cs-feed-save", errorClass: "red" },
});

it.each(["INSUFFICIENT_CREDITS", "SAVE_CONTENT_INSUFFICIENT_CREDITS"])(
  "opens the pricing page and reports nothing for %s",
  async (code) => {
    const { reported, requestUpgradeFlow } = await report(noCredits(code));

    expect(requestUpgradeFlow.mock.calls).toEqual([
      [{ source: "feed-save", pricingHeaderTitle: "You're out of credits" }],
    ]);
    expect(reported).toEqual([]);
  },
);

it("reports a request for the pricing page that rejects", async () => {
  const rejected = new Error("no pricing page");

  const { reported } = await report(
    noCredits("INSUFFICIENT_CREDITS"),
    async () => {
      throw rejected;
    },
  );

  expect(reported).toEqual([captured(rejected)]);
});

it("reports every other failure and opens no page", async () => {
  const offline = new Error("offline");

  const { reported, requestUpgradeFlow } = await report(offline);

  expect(reported).toEqual([captured(offline)]);
  expect(requestUpgradeFlow).not.toHaveBeenCalled();
});

it("emits one showError without reporting for SOCIAL_PROVIDER_NOT_CONFIGURED", async () => {
  const reported: ErrorHandlingBackgroundEvent[] = [];
  const uiEmitted: ExtUIEvent[] = [];
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  events.listen((event) => {
    reported.push(event);
  });
  const uiEvents = new EventEmitter<ExtUIEvent>();
  uiEvents.listen((event) => {
    uiEmitted.push(event);
  });
  const requestUpgradeFlow = vi.fn();

  await Effect.runPromise(
    reportFeedSaveFailureEffect({
      error: Object.assign(new Error("no social provider"), {
        errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
      }),
      context: "cs-feed-save",
      upgrade: { source: "feed-save" },
      deps: {
        getServices: () => ({ upgradeFlow: { requestUpgradeFlow } }),
        bgModules: { errorHandling: { events } },
      } as unknown as Parameters<typeof reportFeedSaveFailureEffect>[0]["deps"],
      uiEvents,
    }),
  );

  expect(reported).toEqual([]);
  expect(requestUpgradeFlow).not.toHaveBeenCalled();
  expect(uiEmitted).toEqual([
    {
      type: "showError",
      errorCategory: "red",
      message: "Saving YouTube and X is not set up on this server.",
      errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
    },
  ]);
});
