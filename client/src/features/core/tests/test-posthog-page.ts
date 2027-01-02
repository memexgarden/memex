import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
import type { TestContext } from "vitest";
import type { AnalyticsAccess } from "@/features/product-analytics/services/types";

// Nothing that a person saved may leave the browser. This runs the real PostHog
// library in a browser, on a page with the marker in every place that can hold
// saved content, and reads all that it sends.
export const MARKER = "sekret";
const PROJECT_KEY = "phc_test";
export const ACCOUNT_CODE = "a".repeat(64);
export const COUNTED: AnalyticsAccess = { mode: "anonymous", endsAt: null };
export const PAUSED: AnalyticsAccess = { mode: "paused", keepsVisitor: false };
export const agreed = (endsAt = Date.now() + 60_000): AnalyticsAccess => ({
  mode: "identified",
  analyticsId: ACCOUNT_CODE,
  endsAt,
  isRecorded: true,
});

const ENTRY = `
  import { Effect } from "effect";
  import { PostHogWebService } from "./posthog-web-service";
  const service = new PostHogWebService({
    projectKey: "${PROJECT_KEY}",
    apiHost: "https://us.i.posthog.com",
    window,
    now: () => Date.now(),
    getContext: () => ({ server: window.server ?? "hosted", surface: "web", release: "1.2.3" }),
  });
  window.applyAccess = (access) => Effect.runPromise(service.applyAccess(access));
  window.capture = (event) => service.capture(event);
`;

const SAVED_ITEM = `
  <article class="card" id="${MARKER}" title="${MARKER}" data-title="${MARKER}">
    <!-- ${MARKER} -->
    <h1>${MARKER} article</h1>
    <a class="link" href="https://${MARKER}.example/${MARKER}" title="${MARKER}">Read ${MARKER}</a>
    <img alt="${MARKER}" src="https://images.example/${MARKER}.png" srcset="https://images.example/${MARKER}.png 2x">
    <div style="background-image: url('https://images.example/${MARKER}.png'); --label: '${MARKER}'">cover</div>
    <svg width="20" height="20"><title>${MARKER}</title><text>${MARKER}</text><image href="https://images.example/${MARKER}.png"/></svg>
    <iframe srcdoc="<p>${MARKER}</p>"></iframe>
    <video poster="https://images.example/${MARKER}.png" src="https://images.example/${MARKER}.mp4"></video>
    <canvas width="50" height="50"></canvas>
    <details><summary>${MARKER}</summary>${MARKER}</details>
    <pre class="md:w-1/2"><code class="language-${MARKER} plan">${MARKER}</code></pre>
    <a class="link ${MARKER}" rel="${MARKER}">Pasted</a>
    <span class="katex"><span class="mord" style="color:${MARKER}">x</span></span>
  </article>`;

const PAGE = `<!doctype html><html><head>
  <title>${MARKER} title</title>
  <meta name="description" content="${MARKER}">
  <meta property="og:title" content="${MARKER}">
  <link rel="icon" href="https://images.example/${MARKER}.ico">
  <script type="application/ld+json">{"@type":"Article","headline":"${MARKER}"}</script>
  <style>.card::after { content: "${MARKER}" } .card { color: red; background: url(https://images.example/${MARKER}.png) }
  @layer utilities { @media (width >= 1px) { .md\\:w-1\\/2 { width: 50% } } }</style>
  </head><body>
  <button aria-label="Delete ${MARKER}">Delete ${MARKER}</button>
  <button id="save">Save</button>
  <label>${MARKER}<input id="search" placeholder="${MARKER}" value="${MARKER}"></label>
  <input type="checkbox" value="${MARKER}">
  <select><option value="${MARKER}">${MARKER}</option></select>
  <textarea>${MARKER}</textarea>
  <div id="note" contenteditable="true">${MARKER}</div>
  ${SAVED_ITEM}
  <div id="memex-in-page-ui-host"><template shadowrootmode="open"><menu>Interface of the extension</menu></template></div>
  </body></html>`;

/** A project whose settings ask for everything the library can collect. */
const GREEDY_PROJECT = {
  supportedCompression: ["gzip-js"],
  elementsChainAsString: true,
  hasFeatureFlags: true,
  autocapture_opt_out: false,
  captureDeadClicks: true,
  capturePerformance: { network_timing: true, web_vitals: true },
  autocaptureExceptions: true,
  heatmaps: true,
  surveys: true,
  sessionRecording: {
    endpoint: "/s/",
    consoleLogRecordingEnabled: true,
    recordCanvas: true,
    canvasFps: 4,
    canvasQuality: "1",
    networkPayloadCapture: { recordBody: true, recordHeaders: true },
    masking: { maskAllInputs: false, maskTextSelector: null },
  },
};

type TestWindow = Window & {
  applyAccess(access: AnalyticsAccess): Promise<void>;
  capture(event: { name: string }): void;
};
type SentEvent = { event: string; properties: Record<string, unknown> };

function readBody(body: Buffer | null): string {
  if (!body) return "";
  return (
    body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body
  ).toString("utf8");
}

/** What runs in the page. */
interface PageScript {
  contents: string;
  resolveDir: string;
  /** What the build of Memex puts into `import.meta.env`. */
  env?: Record<string, string>;
}
const SERVICE_SCRIPT: PageScript = {
  contents: ENTRY,
  resolveDir: new URL("../../product-analytics/services/", import.meta.url)
    .pathname,
};

const bundles = new Map<PageScript, Promise<string>>();
function getBundle(script: PageScript): Promise<string> {
  const { contents, resolveDir, env = {} } = script;
  const bundle =
    bundles.get(script) ??
    build({
      stdin: { resolveDir, contents },
      tsconfig: new URL("../../../../tsconfig.json", import.meta.url).pathname,
      define: {
        "import.meta.env": JSON.stringify(env),
        "process.env.NODE_ENV": '"production"',
      },
      bundle: true,
      write: false,
      logLevel: "error",
    }).then((result) => result.outputFiles[0].text);
  bundles.set(script, bundle);
  return bundle;
}

// The saved page has a link to itself in Memex.
const SAVED_VISIT = {
  url: `https://memex.garden/read/https://${MARKER}.example/${MARKER}?q=${MARKER}&utm_source=news&utm_campaign=${MARKER}#${MARKER}`,
  referer: `https://${MARKER}.example/`,
};

export async function openPage(
  onFinished: TestContext["onTestFinished"],
  {
    url: address = SAVED_VISIT.url,
    referer = SAVED_VISIT.referer,
    script = SERVICE_SCRIPT,
    country,
  }: {
    url?: string;
    referer?: string;
    script?: PageScript;
    /** Where Cloudflare says that the visitor is. */
    country?: string;
  } = {},
) {
  const content = await getBundle(script);
  const browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
  onFinished(() => browser.close());
  // The library ignores browsers that say they are automated.
  const page = await browser.newPage({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
  });
  const requests: Array<{ url: string; body: string }> = [];
  // Every request ends here, so the test reaches no server.
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname.endsWith("posthog.com")) {
      requests.push({
        url: request.url(),
        body: readBody(request.postDataBuffer()),
      });
      return route.fulfill({
        json: url.pathname.endsWith("/config") ? GREEDY_PROJECT : { status: 1 },
        headers: { "access-control-allow-origin": "*" },
      });
    }
    if (country && url.pathname === "/cdn-cgi/trace")
      return route.fulfill({ body: `loc=${country}\n` });
    return url.hostname === "memex.garden"
      ? route.fulfill({ contentType: "text/html", body: PAGE })
      : route.fulfill({ status: 404, body: "" });
  });
  await page.goto(address, { referer });
  await page.addScriptTag({ content });
  const getEvents = (): SentEvent[] =>
    requests.flatMap(({ body }) => {
      if (!body) return [];
      const parsed = JSON.parse(body);
      return Array.isArray(parsed) ? parsed : (parsed.batch ?? [parsed]);
    });
  return {
    page,
    requests,
    reload: async () => {
      await page.reload();
      await page.addScriptTag({ content });
    },
    getEvents,
    /** Of the events with this name, in the order that they left. */
    getIds: (name: string) =>
      getEvents()
        .filter(({ event }) => event === name)
        .map(({ properties }) => properties.distinct_id),
    getNames: () => getEvents().map(({ event }) => event),
    /** Several at once do not wait for each other. */
    applyAccess: (...accesses: AnalyticsAccess[]) =>
      page.evaluate(
        (all) =>
          Promise.all(
            all.map((next) =>
              (window as unknown as TestWindow).applyAccess(next),
            ),
          ),
        accesses,
      ),
    capture: (event: { name: string } & Record<string, unknown>) =>
      page.evaluate(
        (sent) => (window as unknown as TestWindow).capture(sent),
        event,
      ),
    getStored: () =>
      page.evaluate(() => [
        ...Object.keys(localStorage),
        ...Object.keys(sessionStorage),
        ...document.cookie.split("; ").filter(Boolean),
      ]),
  };
}

/** Changes the page in every way that the recorder follows. */
export async function useSavedContent(page: Page) {
  await page.evaluate(
    ({ marker, item }) => {
      const card = document.querySelector<HTMLElement>(".card")!;
      card.insertAdjacentHTML("beforeend", item);
      card.querySelector("h1")!.firstChild!.textContent = `${marker} changed`;
      card.setAttribute("title", `${marker} changed`);
      card.style.setProperty(
        "background-image",
        `url(https://x.example/${marker})`,
      );
      card.style.setProperty("--title", `"${marker}"`);
      document.title = `${marker} changed`;
      const canvas = card.querySelector("canvas")!.getContext("2d")!;
      canvas.fillText(marker, 0, 10);
      const sheet = document.styleSheets[0] as CSSStyleSheet;
      sheet.insertRule(`.late::before { content: "${marker}" }`);
      (sheet.cssRules[0] as CSSStyleRule).style.setProperty(
        "content",
        `"${marker} 2"`,
      );
      const adopted = new CSSStyleSheet();
      adopted.replaceSync(`.adopted::before { content: "${marker}" }`);
      document.adoptedStyleSheets = [adopted];
      const host = document.body.appendChild(
        document.createElement("saved-item"),
      );
      host.attachShadow({ mode: "open" }).innerHTML =
        `<p title="${marker}">${marker}</p>`;
      console.warn(marker);
      console.error(new Error(marker));
      setTimeout(() => {
        throw new Error(marker);
      });
      void fetch(`https://api.example/${marker}`, {
        method: "POST",
        body: marker,
      }).catch(() => {});
      history.pushState({}, "", `/note/${marker}?q=${marker}`);
    },
    { marker: MARKER, item: SAVED_ITEM },
  );
  await page.locator("#search").fill(`${MARKER} typed`);
  await page.locator("#note").pressSequentially(MARKER);
  await page.locator("textarea").fill(`${MARKER} typed`);
  await page.locator("#note").selectText();
  await page.keyboard.press("ControlOrMeta+c");
  await page.getByRole("button", { name: `Delete ${MARKER}` }).click();
  await page.locator("h1").first().click();
  // Quick clicks on a button that does nothing.
  for (let i = 0; i < 4; i++) await page.locator("#save").click();
  // A dead click is only counted a second after the last click on the same button.
  await page.waitForTimeout(1_100);
  await page.locator("#save").click();
}
