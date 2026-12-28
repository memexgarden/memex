// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TranscriptionOffer } from "../ui/transcription-offer";
import { expect, it } from "vitest";
import { getAudioTranscriptionCostLabel } from "./transcription-labels";

it("shows a positive quote for the shortest paid interval", () => {
  const rates = {
    transcriptionCentsPerHour: { hosted: 60, selfHosted: 20 },
    transcriptionSeconds: 1,
  };
  expect(getAudioTranscriptionCostLabel(1, rates)).toBe("0.0167 credits");
  expect(getAudioTranscriptionCostLabel(1, rates, true)).toBe("0.0056 credits");
});

it("renders the current no-caption price on the generate button and removes the action on a failed refresh", () => {
  const render = (selfHosted: boolean, loadState: "success" | "error") => {
    const markup = renderToStaticMarkup(
      createElement(TranscriptionOffer, {
        duration: 300,
        rates: {
          transcriptionCentsPerHour: { hosted: 72, selfHosted: 24 },
          transcriptionSeconds: 300,
        },
        selfHosted,
        loadState,
        retry: () => {},
        loading: false,
        error: null,
        onGenerate: () => {},
      }),
    );
    const doc = new DOMParser().parseFromString(markup, "text/html");
    return doc.body;
  };
  expect(render(false, "success").querySelector("button")?.textContent).toMatch(
    /Generate Transcript.*6 credits/,
  );
  expect(render(true, "success").querySelector("button")?.textContent).toMatch(
    /Generate Transcript.*2 credits/,
  );
  const stale = render(true, "error");
  expect(stale.querySelector("button")?.textContent).toBe("Try again");
  expect(stale.textContent).toContain("2 credits");
  expect(stale.textContent).not.toContain("Generate Transcript");
});
