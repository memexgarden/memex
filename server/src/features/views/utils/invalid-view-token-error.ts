/** The link opens no view, also not later. Clients tell it from an outage. */
export class InvalidViewTokenError extends Error {
  readonly httpStatus = 404;
  readonly errorCode = "invalid_view_token";

  constructor(message: string) {
    super(message);
    this.name = "InvalidViewTokenError";
  }
}
