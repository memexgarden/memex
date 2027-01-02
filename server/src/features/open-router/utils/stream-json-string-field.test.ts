import { describe, expect, it, vi } from "vitest";
import { createTopLevelJsonStringFieldExtractor } from "./stream-json-string-field";

describe("createTopLevelJsonStringFieldExtractor", () => {
  it("fires as soon as embeddingQuery closes before the rest of the JSON arrives", () => {
    const seen: string[] = [];
    const extractor = createTopLevelJsonStringFieldExtractor(
      ["embeddingQuery", "q"],
      (value) => seen.push(value),
    );

    extractor.push('{"embeddingQuery":"grep outperforms ');
    expect(seen).toEqual([]);

    extractor.push('vector search","a":[["grep",1');
    expect(seen).toEqual(["grep outperforms vector search"]);
    expect(extractor.value).toBe("grep outperforms vector search");

    extractor.push('],["vector search",0.9]],"ic":"h"}');
    expect(seen).toEqual(["grep outperforms vector search"]);
  });

  it("handles 1-character chunks with escapes and unicode sequences", () => {
    const onValue = vi.fn();
    const extractor = createTopLevelJsonStringFieldExtractor(
      ["embeddingQuery"],
      onValue,
    );
    const payload =
      '{"embeddingQuery":"caf\\u00e9 \\"quote\\" \\\\ slash","ic":"h"}';

    for (const ch of payload) {
      extractor.push(ch);
    }

    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenCalledWith('café "quote" \\ slash');
  });

  it("ignores nested keys and captures only the top-level field", () => {
    const onValue = vi.fn();
    const extractor = createTopLevelJsonStringFieldExtractor(
      ["embeddingQuery"],
      onValue,
    );

    extractor.push(
      '{"nested":{"embeddingQuery":"wrong"},"arr":[{"embeddingQuery":"also wrong"}],"embeddingQuery":"right"}',
    );

    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenCalledWith("right");
  });

  it("supports compact text and q aliases and ignores code fences or empty values", () => {
    const onValue = vi.fn();
    const extractor = createTopLevelJsonStringFieldExtractor(
      ["text", "embeddingQuery", "q"],
      onValue,
    );

    extractor.push(
      '```json\n{"text":"Kyoto temples","terms":{"temples":1}}\n```',
    );

    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenCalledWith("Kyoto temples");
  });

  it("does not throw if the callback fails", () => {
    const extractor = createTopLevelJsonStringFieldExtractor(
      ["embeddingQuery"],
      () => {
        throw new Error("listener boom");
      },
    );

    expect(() =>
      extractor.push('{"embeddingQuery":"safe value","ic":"h"}'),
    ).not.toThrow();
    expect(extractor.value).toBe("safe value");
  });
});
