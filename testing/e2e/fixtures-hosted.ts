import { gunzipSync } from "node:zlib";
import type { Browser, WebApp } from "@e2e-dev/web";
import { readUserSettings, type TestAccount } from "./fixtures.ts";

const HOSTED_ORIGIN = "https://memex.garden";
const SELF_HOSTED_ORIGIN = "https://memex.family.example";
/** Pages of the website, and where the test build has them. */
const WEBSITE_PAGES: Record<string, string | undefined> = {
  "/privacy": "/website/page.html",
};
/** Headers that Node sets itself, or that no longer fit the unpacked body. */
const OWN_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "host",
  "transfer-encoding",
]);

const keepHeaders = (headers: Iterable<[string, string]>) =>
  Object.fromEntries(
    [...headers].filter(([name]) => !OWN_HEADERS.has(name.toLowerCase())),
  );

interface UsageEvent {
  event: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

/** The body as JSON. It arrives plain, as base64, or as base64 of a gzip body. */
function unpack(body: string): string {
  if (/^[[{]/.test(body)) return body;
  const bytes = Buffer.from(body, "base64");
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return (isGzip ? gunzipSync(bytes) : bytes).toString("utf8");
}

/** All that the page sent to PostHog. The test answers, so nothing arrives there. */
interface SentUsageData {
  events(): UsageEvent[];
  names(): string[];
  /** The paths of the pages in the recordings. */
  recordedPaths(): string[];
  /** The events and other requests that the page made after this time. */
  after(time: number): string[];
  /** The addresses and bodies of all requests, in lower case. */
  text(): string;
}

type OpenedMemex = { app: WebApp; sent: SentUsageData };

/**
 * The test servers take no part in usage data. This shows them as hosted Memex,
 * to a visitor from this country.
 */
export const openAsHostedMemex = (
  app: WebApp,
  browser: Browser,
  { country = "DE" }: { country?: "DE" | "US" } = {},
): Promise<OpenedMemex> => openAt(HOSTED_ORIGIN, app, browser, country);

/** Shows them as a server of a person, with usage data switched on. */
export const openAsSelfHostedMemex = (
  app: WebApp,
  browser: Browser,
): Promise<OpenedMemex> => openAt(SELF_HOSTED_ORIGIN, app, browser);

/** Every request to this address goes to the app under test. */
async function openAt(
  origin: string,
  app: WebApp,
  browser: Browser,
  country?: string,
): Promise<OpenedMemex> {
  const local = new URL(app.baseUrl).origin;
  const requests: Array<{ url: string; body: string; at: number }> = [];

  await browser.addInitScript(
    ({ origin, local }) => {
      // PostHog drops the events of a browser that says it is automated.
      const values = {
        webdriver: false,
        userAgentData: undefined,
        userAgent: navigator.userAgent.replace("HeadlessChrome", "Chrome"),
      };
      for (const [name, value] of Object.entries(values))
        Object.defineProperty(navigator, name, { get: () => value });
      // The routes below see no request of a service worker or a WebSocket, and
      // those would reach the real address.
      ServiceWorkerContainer.prototype.register = () =>
        Promise.reject(new Error("No service worker in this test"));
      const toLocal = (address: string | URL) =>
        String(address).replace(
          origin.replace("https", "wss"),
          local.replace("http", "ws"),
        );
      window.WebSocket = class extends WebSocket {
        constructor(address: string | URL, protocols?: string | string[]) {
          super(toLocal(address), protocols);
        }
      };
      // A route gives a body as text, which breaks packed bytes. As base64
      // they arrive whole.
      Reflect.deleteProperty(window, "CompressionStream");
      const toText = <Body>(body: Body): Body | string => {
        if (!(body instanceof ArrayBuffer)) return body;
        const bytes = new Uint8Array(body);
        return bytes[0] === 0x1f && bytes[1] === 0x8b
          ? btoa(
              Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
            )
          : body;
      };
      const send = window.fetch.bind(window);
      window.fetch = (input, init) =>
        send(input, init?.body ? { ...init, body: toText(init.body) } : init);
      const texts = new WeakMap<Blob, string>();
      window.Blob = class extends Blob {
        constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
          const readable = parts.map(toText);
          super(readable, options);
          texts.set(this, readable.join(""));
        }
      };
      // A route misses the last requests of a page that closes, so they would
      // reach PostHog. The next page sends them instead.
      const LAST_REQUESTS = "test-last-requests";
      const readLast = () =>
        JSON.parse(sessionStorage.getItem(LAST_REQUESTS) ?? "[]") as Array<
          [url: string, body: string]
        >;
      navigator.sendBeacon = (url, body) => {
        const text = body instanceof Blob ? texts.get(body) : body;
        const last = [...readLast(), [String(url), String(text ?? "")]];
        sessionStorage.setItem(LAST_REQUESTS, JSON.stringify(last));
        return true;
      };
      if (window.origin === origin && window.top === window) {
        for (const [url, body] of readLast())
          void send(url, { method: "POST", body });
        sessionStorage.removeItem(LAST_REQUESTS);
      }
    },
    { origin, local },
  );
  await browser.route(/^https:\/\/[\w-]+(\.i)?\.posthog\.com\//, (route) => {
    const { url, postData } = route.request;
    requests.push({ url, body: postData ?? "", at: Date.now() });
    return route.fulfill({
      json: url.includes("/config")
        ? {
            autocapture_opt_out: false,
            sessionRecording: { endpoint: "/s/" },
          }
        : { status: 1 },
      headers: { "access-control-allow-origin": "*" },
    });
  });
  await browser.route(`${origin}/**`, async (route) => {
    const { url, method, headers, postData } = route.request;
    const address = new URL(url);
    const { search } = address;
    const pathname =
      country && address.pathname === "/"
        ? "/website/page.html"
        : (WEBSITE_PAGES[address.pathname] ?? address.pathname);
    // Cloudflare, which serves hosted Memex, answers this one itself.
    if (country && pathname === "/cdn-cgi/trace")
      return route.fulfill({ body: `h=memex.garden\nloc=${country}\n` });
    const response = await fetch(`${local}${pathname}${search}`, {
      method,
      headers: {
        ...keepHeaders(Object.entries(headers)),
        ...(headers.origin ? { origin: local } : {}),
      },
      body: postData,
      redirect: "manual",
    });
    const body = Buffer.from(await response.arrayBuffer());
    const isRuntimeConfig = pathname === "/runtime-config.js";
    await route.fulfill({
      status: response.status,
      headers: keepHeaders(response.headers),
      body: isRuntimeConfig
        ? body
            .toString("utf8")
            .replaceAll(local, origin)
            .replace('"usageData":false', '"usageData":true')
        : body,
    });
  });

  const readBody = ({ body }: { body: string }): UsageEvent[] => {
    if (!body) return [];
    const parsed: unknown = JSON.parse(unpack(body));
    const { batch = parsed } = parsed as { batch?: unknown };
    return (Array.isArray(batch) ? batch : [batch]) as UsageEvent[];
  };
  const events = () => requests.flatMap(readBody);
  return {
    app: {
      ...app,
      baseUrl: origin,
      open: (address?: string) =>
        browser.goto(new URL(address ?? "/", origin).href),
    } as WebApp,
    sent: {
      events,
      names: () => events().map(({ event }) => event),
      recordedPaths: () =>
        events()
          .flatMap(({ properties }) => properties.$snapshot_data ?? [])
          .flatMap((part) => {
            const { data } = part as { data?: { href?: string } };
            return data?.href ? [new URL(data.href).pathname] : [];
          }),
      after: (time) => [
        ...events()
          .filter(({ timestamp }) => Date.parse(timestamp) > time)
          .map(({ event }) => event),
        ...requests
          .filter(({ body, at }) => !body && at > time)
          .map(({ url }) => url),
      ],
      text: () =>
        [
          ...requests.map(({ url }) => url),
          ...events().map((event) => JSON.stringify(event)),
        ]
          .join("\n")
          .toLowerCase(),
    },
  };
}

export async function storedConsent(
  account: TestAccount,
): Promise<string | null> {
  const settings = (await readUserSettings(account)) as {
    productAnalytics?: { consent?: string };
  };
  return settings.productAnalytics?.consent ?? null;
}
