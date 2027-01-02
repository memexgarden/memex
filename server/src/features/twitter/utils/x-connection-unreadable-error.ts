/** Temporary: without the connection the account of new X keys is unchecked. */
export class XConnectionUnreadableError extends Error {
  readonly httpStatus = 503;
  readonly errorCode = "x_connection_unreadable";

  constructor(cause: unknown) {
    super(
      "Memex could not check the X account that X sync uses, so it did not save the X API keys. Try again in a moment.",
      { cause },
    );
    this.name = "XConnectionUnreadableError";
  }
}
