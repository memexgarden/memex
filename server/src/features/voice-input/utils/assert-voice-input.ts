/** Without a 4xx status the server replaces the message with a generic one. */
export function invalidRecording(message: string): Error {
  return Object.assign(new Error(message), { httpStatus: 400 });
}

/** Refuses fields of a wrong type before the recording is sent anywhere. */
export function assertVoiceInput(input: unknown): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw invalidRecording("The input must be an object");
  }
  const fields = input as Record<string, unknown>;
  for (const name of ["audioBase64", "mimeType"]) {
    if (typeof fields[name] !== "string") {
      throw invalidRecording(`${name} must be a string`);
    }
  }
  if (fields.selectedText != null && typeof fields.selectedText !== "string") {
    throw invalidRecording("selectedText must be a string");
  }
}
