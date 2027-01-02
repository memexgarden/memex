/** X tries again after a 503. A 404 would say that the address is wrong. */
export class XWebhookKeysUnavailableError extends Error {
  readonly httpStatus = 503;

  constructor(cause?: unknown) {
    super("The X keys of this webhook are not usable", { cause });
    this.name = "XWebhookKeysUnavailableError";
  }
}
