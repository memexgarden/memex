import type { IncomingMessage, ServerResponse } from "node:http";

/** The planned limit. Until real sizes are known, a larger request only logs. */
const PLANNED_JSON_BODY_LIMIT_BYTES = 1024 * 1024;

/** The path without its ids and its query. */
function describePath(url: string | undefined): string {
  return (url ?? "").split("?", 1)[0].replace(/\/[^/]*\d[^/]*/g, "/:id");
}

export async function readJsonBody<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = Buffer.concat(chunks);
  if (body.length > PLANNED_JSON_BODY_LIMIT_BYTES) {
    console.warn("[provider-runtime] request_body_over_planned_limit", {
      method: request.method,
      path: describePath(request.url),
      bytes: body.length,
    });
  }
  const raw = body.toString("utf8").trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

export function writeJson(
  response: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    ...headers,
  });
  response.end(`${JSON.stringify(value)}\n`);
}

export function encodeNdjson(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

export function getBearerToken(request: IncomingMessage): string {
  const [scheme, token] = (request.headers.authorization ?? "").split(/\s+/, 2);
  return scheme?.toLowerCase() === "bearer" ? (token ?? "") : "";
}
