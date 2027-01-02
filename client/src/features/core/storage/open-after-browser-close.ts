/**
 * Opens a database, and tries one more time when the browser refuses the first
 * request. Chrome does that directly after it closed the connection, for
 * example while it clears the site data. The next request succeeds.
 */
export async function openAfterBrowserClose(
  open: () => Promise<IDBDatabase>,
): Promise<IDBDatabase> {
  try {
    return await open();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return open();
    }
    throw error;
  }
}
