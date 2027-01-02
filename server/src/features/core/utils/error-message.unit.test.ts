import { expect, it } from "vitest";
import { getErrorMessage } from "./error-message";

it("gives a message for an object without a message that contains itself", async () => {
  const error: Record<string, unknown> = { retries: 2 };
  error.self = error;

  await expect(getErrorMessage(error)).resolves.toBe("[object Object]");
});
