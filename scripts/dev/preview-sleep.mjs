import { createServer } from "node:http";

/** Not 0 or 1, because those end the preview instead of putting it to sleep. */
export const PREVIEW_IDLE_EXIT_CODE = 75;

/**
 * An open tab asks the web port again and again for its hot-reload connection.
 * Only a person or a tool that opens a page may start the preview.
 */
export function opensPreview(headers) {
  if (headers.upgrade) return false;
  const mode = headers["sec-fetch-mode"];
  return (
    mode === undefined ||
    mode === "navigate" ||
    Boolean(headers.accept?.includes("text/html"))
  );
}

/**
 * Holds the web port of a sleeping preview until somebody opens a page, then
 * frees it for the web app. The page request stays open. Call the returned
 * function when the web app listens, to send the request there.
 */
export async function waitForPreviewVisit(port, { onListening } = {}) {
  const server = createServer();
  const visit = new Promise((resolve) => {
    server.on("request", (request, response) => {
      response.setHeader("connection", "close");
      if (!opensPreview(request.headers)) {
        response.writeHead(503).end();
        return;
      }
      server.close();
      resolve(() =>
        response.writeHead(307, { location: request.url ?? "/" }).end(),
      );
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, resolve);
  });
  onListening?.();
  return visit;
}
