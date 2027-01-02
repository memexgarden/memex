export function getRpcAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (
    reason instanceof Error ||
    (typeof DOMException !== "undefined" && reason instanceof DOMException)
  ) {
    return reason;
  }
  const message =
    typeof reason === "string" && reason.length > 0
      ? reason
      : "The operation was aborted.";
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
