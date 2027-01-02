/** The owner removed this person from the view, so its link adds them no more. */
export class RemovedFromViewError extends Error {
  readonly httpStatus = 403;
  readonly errorCode = "removed_from_view";

  constructor() {
    super("The owner removed you from this view");
    this.name = "RemovedFromViewError";
  }
}
