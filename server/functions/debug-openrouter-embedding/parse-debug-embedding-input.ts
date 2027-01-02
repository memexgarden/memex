import type { DebugEmbeddingInput } from "./types.ts";

const isOptional = (value: unknown, matches: (value: unknown) => boolean) =>
  value == null || matches(value);

const FIELD_CHECKS: Partial<
  Record<keyof DebugEmbeddingInput, [(value: unknown) => boolean, string]>
> = {
  // The model becomes part of the request path.
  model: [
    (value) => typeof value === "string" && /^[\w-]+(?:\.[\w-]+)*$/.test(value),
    "a model name",
  ],
  dimensions: [
    (value) => Number.isSafeInteger(value) && Number(value) > 0,
    "a positive whole number",
  ],
  encoding_format: [(value) => typeof value === "string", "text"],
  vertex: [(value) => typeof value === "boolean", "true or false"],
  vertexServiceUsage: [
    (value) => value === "status" || value === "enable",
    '"status" or "enable"',
  ],
};

export function parseDebugEmbeddingInput(
  body: unknown,
): { input: DebugEmbeddingInput } | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "The body must be a JSON object" };
  const input: DebugEmbeddingInput = body;
  for (const [field, [matches, expected]] of Object.entries(FIELD_CHECKS)) {
    if (!isOptional(input[field as keyof DebugEmbeddingInput], matches))
      return { error: `${field} must be ${expected}` };
  }
  return { input };
}
