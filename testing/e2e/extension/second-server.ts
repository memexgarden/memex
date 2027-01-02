import { randomUUID } from "node:crypto";
import {
  createServer,
  request as sendRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/** What the server answers when the extension asks if both fit together. */
export type SecondServerCompatibility =
  | "compatible"
  | "server_update_required"
  | "extension_update_required"
  | "down";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

const TEXT_CONTENT = /^(text\/|application\/(json|javascript))/;

/**
 * A second self-hosted Memex server on its own origin, for scenarios that add
 * a server to the extension. It passes each request on to the server of the
 * namespace and replaces that server's origin and instance ID with its own, so
 * accounts, sign-in links and pairing codes are real. Only the answers about
 * versions and updates are its own: no release can install in a test.
 */
export class SecondServer {
  readonly #upstream: string;
  readonly #upstreamInstanceId: string;
  readonly #instanceId = randomUUID();
  readonly #server: Server;
  #origin = "";
  #isUpdateRequested = false;
  #signInLinks = 0;
  version: string;
  compatibility: SecondServerCompatibility = "compatible";

  private constructor(options: {
    upstream: string;
    instanceId: string;
    version: string;
  }) {
    this.#upstream = options.upstream;
    this.#upstreamInstanceId = options.instanceId;
    this.version = options.version;
    this.#server = createServer((request, response) => {
      this.#answer(request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(502);
        response.end(String(error));
      });
    });
  }

  static async start(upstream: string): Promise<SecondServer> {
    const response = await fetch(`${upstream}/.well-known/mem?schemaVersion=2`);
    const { instanceId, serverVersion } = (await response.json()) as {
      instanceId: string;
      serverVersion: string;
    };
    const second = new SecondServer({
      upstream,
      instanceId,
      version: serverVersion,
    });
    await new Promise<void>((resolve) =>
      second.#server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = second.#server.address() as AddressInfo;
    second.#origin = `http://127.0.0.1:${port}`;
    return second;
  }

  get origin(): string {
    return this.#origin;
  }

  /** Whether an admin asked this server to update. */
  get isUpdateRequested(): boolean {
    return this.#isUpdateRequested;
  }

  /** How often a website recorded the link that signs the extension in. */
  get signInLinks(): number {
    return this.#signInLinks;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  async #answer(request: IncomingMessage, response: ServerResponse) {
    const { pathname } = new URL(request.url ?? "/", this.#origin);
    const own = this.#ownAnswer(request, pathname);
    if (own) {
      response.writeHead(own.status, { "content-type": "application/json" });
      response.end(JSON.stringify(own.body));
      return;
    }
    const answer = await this.#pass(request);
    if (pathname === "/.well-known/mem") {
      answer.body = changeJson(answer.body, { serverVersion: this.version });
    }
    if (pathname === "/api/compatibility") this.#judge(answer);
    if (
      pathname === "/api/v1/auth/extension-link" &&
      request.method === "POST" &&
      answer.status === 204
    ) {
      response.on("finish", () => {
        this.#signInLinks += 1;
      });
    }
    delete answer.headers["transfer-encoding"];
    response.writeHead(answer.status, {
      ...answer.headers,
      connection: "close",
      "content-length": answer.body.length,
    });
    response.end(answer.body);
  }

  /** The answers about the version, the update and its state. */
  #ownAnswer(request: IncomingMessage, pathname: string) {
    if (pathname === "/version") {
      return { status: 200, body: { serverVersion: this.version } };
    }
    if (pathname === "/api/compatibility" && this.compatibility === "down") {
      return { status: 503, body: { message: "The server restarts" } };
    }
    if (!pathname.startsWith("/api/admin/")) return null;
    if (!request.headers.authorization?.startsWith("Bearer ")) {
      return { status: 401, body: { message: "Sign in first" } };
    }
    if (pathname === "/api/admin/status") {
      return { status: 200, body: { operations: {} } };
    }
    if (pathname === "/api/admin/updates/request") {
      this.#isUpdateRequested = true;
      return {
        status: 200,
        body: { state: { installedVersion: this.version }, release: null },
      };
    }
    return null;
  }

  #judge(answer: Answer) {
    const status = this.compatibility;
    if (status === "compatible" || status === "down") {
      answer.body = changeJson(answer.body, { serverVersion: this.version });
      return;
    }
    const component =
      status === "server_update_required" ? "server" : "extension";
    answer.status = 426;
    answer.body = changeJson(answer.body, {
      error: "memex_incompatible_client",
      errorCode: status,
      message: `Update the ${component} first.`,
      blocked: true,
      componentToUpdate: component,
      serverVersion: this.version,
    });
  }

  async #pass(request: IncomingMessage): Promise<Answer> {
    const toUpstream = (text: string) =>
      text
        .replaceAll(this.#origin, this.#upstream)
        .replaceAll(this.#instanceId, this.#upstreamInstanceId);
    const toOwn = (text: string) =>
      text
        .replaceAll(this.#upstream, this.#origin)
        .replaceAll(
          this.#upstream.replace("http:", "ws:"),
          this.#origin.replace("http:", "ws:"),
        )
        .replaceAll(this.#upstreamInstanceId, this.#instanceId);
    const sent = await readBody(request);
    const body = isText(request.headers)
      ? Buffer.from(toUpstream(sent.toString("utf8")))
      : sent;
    const headers = changeHeaders(request.headers, toUpstream);
    // Browsers share cookies across ports on 127.0.0.1; scope each server's
    // cookies to its instance ID so two second servers stay signed out of each other.
    const cookiePrefix = `s_${this.#instanceId.slice(0, 8)}_`;
    const ownCookies = unscopeCookieHeader(headers.cookie, cookiePrefix);
    if (ownCookies) headers.cookie = ownCookies;
    else delete headers.cookie;
    delete headers.upgrade;
    delete headers["transfer-encoding"];
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      sendRequest(
        new URL(request.url ?? "/", this.#upstream),
        {
          method: request.method,
          agent: false,
          headers: {
            ...headers,
            host: new URL(this.#upstream).host,
            connection: "close",
            "accept-encoding": "identity",
            "content-length": body.length,
          },
        },
        resolve,
      )
        .on("error", reject)
        .end(body);
    });
    const received = await readBody(answer);
    const responseHeaders = changeHeaders(answer.headers, toOwn);
    if (responseHeaders["set-cookie"]) {
      responseHeaders["set-cookie"] = scopeSetCookieHeaders(
        responseHeaders["set-cookie"],
        cookiePrefix,
      );
    }
    return {
      status: answer.statusCode ?? 502,
      headers: responseHeaders,
      body: isText(answer.headers)
        ? Buffer.from(toOwn(received.toString("utf8")))
        : received,
    };
  }
}

function unscopeCookieHeader(
  header: string | string[] | undefined,
  prefix: string,
): string | undefined {
  if (!header) return undefined;
  const raw = Array.isArray(header) ? header.join("; ") : header;
  const kept = raw
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix))
    .map((part) => part.slice(prefix.length));
  return kept.length > 0 ? kept.join("; ") : undefined;
}

function scopeSetCookieHeaders(
  header: string | string[],
  prefix: string,
): string[] {
  const list = Array.isArray(header) ? header : [header];
  return list.map((cookie) => `${prefix}${cookie}`);
}

function isText(headers: IncomingHttpHeaders): boolean {
  return TEXT_CONTENT.test(headers["content-type"] ?? "");
}

function changeHeaders(
  headers: IncomingHttpHeaders,
  change: (value: string) => string,
): IncomingHttpHeaders {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.map(change) : value && change(value),
    ]),
  );
}

function changeJson(body: Buffer, changes: Record<string, unknown>): Buffer {
  const value = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
  return Buffer.from(JSON.stringify({ ...value, ...changes }));
}

async function readBody(message: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
