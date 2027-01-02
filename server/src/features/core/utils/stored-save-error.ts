/** Only the handler that stored a save can acknowledge it on an error. */
const requests = new WeakMap<object, string>();

export function acknowledgeSave(error: unknown, requestId: string) {
  if (error && typeof error === "object") requests.set(error, requestId);
}

export function storedSaveReceipt(error: unknown) {
  const processingRequestId =
    error && typeof error === "object" ? requests.get(error) : undefined;
  return processingRequestId ? { processingRequestId } : {};
}
