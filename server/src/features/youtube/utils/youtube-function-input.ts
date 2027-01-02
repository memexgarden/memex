const TRANSCRIPT_SOURCES = new Set<unknown>(["captions", "audio"]);

/** Without a 4xx status the server replaces the message with a generic one. */
function assertInput(isValid: boolean, message: string): void {
  if (!isValid) throw Object.assign(new Error(message), { httpStatus: 400 });
}

function readFields(input: unknown): Record<string, unknown> {
  assertInput(
    typeof input === "object" && input !== null && !Array.isArray(input),
    "The input must be an object",
  );
  return input as Record<string, unknown>;
}

export function assertFetchTranscriptInput(input: unknown): void {
  const fields = readFields(input);
  for (const name of ["videoId", "language"]) {
    const value = fields[name];
    assertInput(typeof value === "string", `${name} must be a string`);
    assertInput(String(value).trim().length > 0, `${name} is required`);
  }
  assertInput(
    fields.source == null || TRANSCRIPT_SOURCES.has(fields.source),
    "source must be captions or audio",
  );
}

/** A null field counts as absent, as in the other functions. */
export function assertEnrichYoutubeInput(input: unknown): void {
  const fields = readFields(input);
  for (const name of ["entity_id", "reason", "processingRequestId"]) {
    assertInput(
      fields[name] == null || typeof fields[name] === "string",
      `${name} must be a string`,
    );
  }
  for (const name of ["waitForEnrichment", "skipBilling"]) {
    assertInput(
      fields[name] == null || typeof fields[name] === "boolean",
      `${name} must be true or false`,
    );
  }
}
