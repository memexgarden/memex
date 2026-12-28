import dns from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https, { type RequestOptions } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { isIP } from "node:net";
import { duplexPair } from "node:stream";
import { urlToHttpOptions } from "node:url";
import { answerPage, isReplayHost } from "../page-recordings.ts";
/** Only a public address passes the checks of the backend. HTTPS never connects to it. */
const PAGE_ADDRESS = { address: "93.184.216.34", family: 4 };

const pageServer = http.createServer(answerPage);

/** A connection to the page server without the network. */
function connectToPageServer() {
  const [client, server] = duplexPair();
  pageServer.emit("connection", server);
  return client;
}

const isOptions = (value: unknown): value is RequestOptions =>
  value !== null && typeof value === "object" && !(value instanceof URL);

/** A pinned HTTP request has an address as its host, and the name in a header. */
function requestedHost(options: RequestOptions) {
  const host = options.servername ?? options.hostname ?? options.host;
  if (!host || !isIP(host) || Array.isArray(options.headers)) return host;
  const name = Object.entries(options.headers ?? {}).find(
    ([key]) => key.toLowerCase() === "host",
  )?.[1];
  return typeof name === "string" ? name : host;
}

type RequestArguments = [
  target: string | URL | RequestOptions,
  ...rest: (RequestOptions | ((response: IncomingMessage) => void))[],
];

/**
 * Answers each `node:http` and `node:https` request to a host that
 * `isReplayHost` accepts: Wikipedia, Wikimedia and the hosts of the recordings.
 * A replacement of `fetch` does not cover these requests, because the backend
 * checks and pins the address of an outside server with `node:dns`. All other
 * hosts stay live.
 */
export function replayRecordedPage(): void {
  const sendLocal = http.request;
  for (const transport of [http, https]) {
    const liveRequest = transport.request as (
      ...input: RequestArguments
    ) => http.ClientRequest;

    transport.request = ((...input: RequestArguments) => {
      const [target, ...rest] = input;
      const options = isOptions(target)
        ? target
        : { ...urlToHttpOptions(new URL(target)), ...rest.find(isOptions) };
      const host = requestedHost(options);
      if (!host || !isReplayHost(host)) return liveRequest(...input);
      return sendLocal(
        {
          ...options,
          protocol: "http:",
          headers: { ...options.headers, host },
          agent: undefined,
          createConnection: connectToPageServer,
        },
        rest.find((entry) => typeof entry === "function"),
      );
    }) as typeof https.request;

    transport.get = ((...input: RequestArguments) => {
      const req = (
        transport.request as (...args: RequestArguments) => http.ClientRequest
      )(...input);
      req.end();
      return req;
    }) as typeof https.get;
  }
  const liveLookup = dns.lookup as (...input: unknown[]) => Promise<unknown>;
  dns.lookup = ((hostname: string, ...rest: unknown[]) =>
    isReplayHost(hostname)
      ? Promise.resolve(
          rest.some((entry) => isOptions(entry) && "all" in entry && entry.all)
            ? [PAGE_ADDRESS]
            : PAGE_ADDRESS,
        )
      : liveLookup(hostname, ...rest)) as typeof dns.lookup;
  // The backend imports both functions by name.
  syncBuiltinESMExports();
}
