import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { XaiSpeechToTextService } from "./xai-speech-to-text-service";

afterEach(() => vi.restoreAllMocks());

function transcribe(answer: unknown) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(answer));
  return Effect.runPromise(
    new XaiSpeechToTextService({ apiKey: "key" }).transcribeMediaUrl(
      "https://media.example/audio.mp3",
    ),
  );
}

const segment = { text: "Hello there", start: 0, end: 2 };

it("keeps the valid words of a damaged answer", async () => {
  const words = [
    null,
    { word: "Hello", start: 0, end: 1 },
    "damaged",
    { word: "there", start: 1, end: 2 },
    { word: "lost" },
  ];

  expect(await transcribe({ words })).toEqual({
    text: "Hello there",
    segments: [segment],
  });
});

it("uses the valid segments when no word is usable", async () => {
  expect(
    await transcribe({
      words: [null, { word: "lost" }],
      segments: [null, segment],
    }),
  ).toEqual({ text: "Hello there", segments: [segment] });
});
