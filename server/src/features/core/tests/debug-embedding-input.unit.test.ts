import { expect, it } from "vitest";

// The test type check cannot read the `.ts` import paths of server/functions.
const { parseDebugEmbeddingInput } = (await import(
  `../../../../functions/debug-openrouter-embedding/${"parse-debug-embedding-input"}.ts`
)) as { parseDebugEmbeddingInput: (body: unknown) => unknown };

it("accepts the declared fields", () => {
  const input = {
    vertex: true,
    model: "gemini-embedding-2",
    input: "test",
    dimensions: 768,
  };
  expect(parseDebugEmbeddingInput(input)).toEqual({ input });
  expect(parseDebugEmbeddingInput({ vertexServiceUsage: "status" })).toEqual({
    input: { vertexServiceUsage: "status" },
  });
});

it.each([
  ["a list", [], "body"],
  [
    "a mode that would enable a service",
    { vertexServiceUsage: "on" },
    "vertexServiceUsage",
  ],
  ["a model that leaves the path", { model: "../x" }, "model"],
  ["a fraction of a dimension", { dimensions: 1.5 }, "dimensions"],
  ["a flag as text", { vertex: "true" }, "vertex"],
])("refuses %s and names the field", (_name, body, field) => {
  expect(parseDebugEmbeddingInput(body)).toEqual({
    error: expect.stringContaining(field),
  });
});
