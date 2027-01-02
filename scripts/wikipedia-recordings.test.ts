import assert from "node:assert/strict";
import { readFileSync, readdirSync, globSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { Effect } from "effect";
import {
  isReplayHost,
  recordedFetch,
  recordedPage,
  recordingName,
  recordingUrl,
} from "../testing/e2e/page-recordings.ts";
import { buildFakeOpenRouter } from "../testing/e2e/scripts/namespace-overrides.mjs";
import { cleanPage } from "../testing/e2e/scripts/clean-page.mjs";
import { replayRecordedPage } from "../testing/e2e/fake-openrouter/recorded-page.ts";

test("web, extension, seeds and chat citations have complete Wikipedia recordings", () => {
  const urls = new Set<string>();
  for (const file of globSync(
    [
      "testing/e2e/{scenarios,extension,page-objects}/**/*.ts",
      "testing/e2e/fixtures*.ts",
      "testing/e2e/seed-catalog.json",
      "testing/e2e/captures/*.json",
      // Backend tests save these pages through the same namespace.
      "server/src/**/*.test.ts",
    ],
    { exclude: ["**/mobile/**"] },
  )) {
    const source = readFileSync(file, "utf8");
    for (const [url] of source.matchAll(
      /https?:\/\/[\w.-]+\.wikipedia\.org\/wiki\/[^"'\s`#$]+/g,
    ))
      // Backend tests add a query to get an address of their own. They store
      // the row themselves and never fetch it.
      if (!file.startsWith("server/") || !url.includes("?")) urls.add(url);
    // Resolve the article list used by infinite scroll independently of the seed.
    for (const [, list, base] of source.matchAll(
      /\[([^[\]]+)\]\.map\(\(article\) => `(https:\/\/en\.wikipedia\.org\/wiki\/)\$\{article\}`\)/g,
    )) {
      for (const [, name] of list!.matchAll(/"([^"]+)"/g))
        urls.add(base! + name);
    }
  }
  assert.ok(urls.size >= 35);
  for (const url of urls) {
    let page = recordedPage(url);
    for (let i = 0; i < 5 && page.headers.location; i++)
      page = recordedPage(new URL(page.headers.location, url).href);
    assert.equal(page.status, 200, url);
    assert.match(page.body.toString(), /<title>.+Wikipedia/);
  }
});

test("each page of another site in a scenario has a recording", () => {
  // Memex refuses Facebook Stories before any request, so they need none.
  const live =
    /(?:^|\.)(?:youtube\.com|x\.com|reddit\.com|openrouter\.ai|facebook\.com)$/;
  const urls = new Set<string>();
  for (const file of globSync(
    [
      "testing/e2e/{scenarios,extension,page-objects}/**/*.ts",
      "testing/e2e/seed-catalog.json",
    ],
    { exclude: ["**/mobile/**"] },
  )) {
    let source = readFileSync(file, "utf8");
    // A test can build an address from a constant of its file.
    for (const [, name, base] of source.matchAll(
      /const (\w+)\s*=\s*"(https:\/\/[^"]+)"/g,
    ))
      source = source.replaceAll("${" + name + "}", base!);
    for (const [url] of source.matchAll(
      /(?<=["'`])https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/(?:%[0-9a-f]{2}|[^"'`\s*$%\\])*(?=["'`])/gi,
    )) {
      const { hostname } = new URL(url);
      if (!live.test(hostname) && !hostname.endsWith(".invalid")) urls.add(url);
    }
  }
  assert.ok(urls.size >= 100);
  for (const url of urls) {
    assert.ok(isReplayHost(new URL(url).hostname), url);
    let page = recordedPage(url);
    if (page.headers.location)
      page = recordedPage(new URL(page.headers.location, url).href);
    assert.equal(page.status, 200, url);
  }
});

test("no recording outside Wikipedia has keys or outside scripts", () => {
  const folder = new URL("../testing/e2e/captures/pages/", import.meta.url);
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json") || /wiki[pm]edia\.org/.test(name)) continue;
    const { request } = JSON.parse(readFileSync(new URL(name, folder), "utf8"));
    const { headers, body } = recordedPage(request.url);
    const type = headers["content-type"]!;
    if (!/html|javascript|json/.test(type)) continue;
    const text = body.toString();
    assert.ok(cleanPage(text, request.url) === text, request.url);
  }
});

test("the recorder removes keys and the scripts of other sites, also on github.io", () => {
  const own = '<script src="https://mozilla.github.io/a.js"></script>';
  const other =
    '<script src="https://other.github.io/a.js"></script>' +
    '<script src = "https://ads.example/a.js"></script>' +
    `<style>@import"https://fonts.example/a.css";</style>`;
  // The text of an article stays.
  const code = "<code>@import url('https://fonts.example/a.css');</code>";
  const page = code + own + other + '{"apiKey":"abc"} {apiKey:"abc"}';
  assert.equal(
    cleanPage(page, "https://mozilla.github.io/pdf.js/web/viewer.html"),
    code + own + '<style></style>{"apiKey":"removed"} {apiKey:"removed"}',
  );
});

test("a feed probe gets 404 and a missing page fails", () => {
  const read = (path: string) =>
    recordedFetch(new Request("https://developer.mozilla.org" + path));
  for (const path of ["/feed", "/rss.xml", "/blog/feed/"])
    assert.equal(read(path).status, 404);
  for (const path of ["/index", "/blog/index/"])
    assert.throws(() => read(path), /record-page\.mjs/);
});

test("a script or font without a recording gets 404 and a style fails", () => {
  const read = (name: string) =>
    recordedFetch(
      new Request("https://developer.mozilla.org/static/client/" + name),
    );
  for (const name of ["index.33070e990dad7339.js", "a.mjs", "inter.woff2"])
    assert.equal(read(name).status, 404);
  assert.throws(() => read("missing.css"), /record-page\.mjs/);
});

test("a page without a recording fails, also with a name like that of a file", () => {
  assert.throws(
    () =>
      recordedFetch(new Request("https://en.wikipedia.org/wiki/Missing.js")),
    /record-page\.mjs/,
  );
  assert.throws(
    () =>
      recordedFetch(
        new Request("https://developer.mozilla.org/missing.js", {
          headers: { "sec-fetch-dest": "document" },
        }),
      ),
    /record-page\.mjs/,
  );
});

test("extension pages replay styles while icon and thumbnail probes stay local", () => {
  const urls = new Set<string>();
  for (const file of globSync("testing/e2e/scenarios/extension/**/*.ts")) {
    for (const [url] of readFileSync(file, "utf8").matchAll(
      /https:\/\/en\.wikipedia\.org\/wiki\/[A-Za-z_]+/g,
    ))
      urls.add(url);
  }
  assert.ok(urls.size);
  for (const url of urls) {
    const html = recordedPage(url).body.toString();
    for (const [, href] of html.matchAll(
      /<link rel="stylesheet" href="(\/w\/load.php[^"]+)"/g,
    )) {
      const style = recordedPage(
        new URL(href!.replaceAll("&amp;", "&"), url).href,
      );
      assert.match(style.headers["content-type"]!, /^text\/css/);
    }
  }
  assert.equal(
    recordedFetch(
      new Request("https://en.wikipedia.org/", {
        headers: { "user-agent": "FaviconFetcher/1.0" },
      }),
    ).status,
    404,
  );
  // A citation shows the site icon in place of its number only when the
  // server finds an icon at one of the usual paths.
  const icon = recordedFetch(
    new Request("https://en.wikipedia.org/favicon.ico", {
      headers: { "user-agent": "FaviconFetcher/1.0" },
    }),
  );
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type")!, /^image\//);
  assert.equal(
    recordedFetch(new Request("https://upload.wikimedia.org/example.jpg"))
      .status,
    404,
  );
});

test("fragments and campaign tags share a recording, other queries do not", () => {
  const url = "https://en.wikipedia.org/wiki/Kefir";
  assert.deepEqual(
    recordedPage(url + "#:~:text=Kefir"),
    recordedPage(url + "#History"),
  );
  const tracked = "https://en.wikipedia.org/wiki/Mitochondrion";
  assert.deepEqual(
    recordedPage(tracked + "?utm_source=newsletter&utm_medium=email"),
    recordedPage(tracked),
  );
  // The recorder stores a page under this address.
  assert.equal(
    recordingUrl(tracked + "?utm_source=newsletter#History"),
    tracked,
  );
  assert.throws(
    () => recordedPage(url + "?missing"),
    /Kefir\?missing.*record-page.mjs/,
  );
  assert.equal(isReplayHost("en.wikipedia.org.example.com"), false);
  assert.equal(isReplayHost("upload.wikimedia.org"), true);
});

test("the recorder writes each article to the file that its recording names", () => {
  const article = (name: string) =>
    recordingName(recordingUrl("https://en.wikipedia.org/wiki/" + name));
  assert.equal(article("Kefir"), "en.wikipedia.org-Kefir");
  for (const name of ["Café", "AC/DC"]) {
    const file = article(name) + ".html.gz";
    // The recorder resolves the name as a URL, which decodes escapes.
    const written = fileURLToPath(new URL("pages/" + file, import.meta.url));
    assert.equal(written, path.join(import.meta.dirname, "pages", file), name);
  }
  assert.notEqual(article("Café"), article("AC/DC"));
});

test("pinned HTTP and HTTPS serve recordings and refuse an unknown article without DNS", async () => {
  replayRecordedPage();
  const { address } = await dns.lookup("en.wikipedia.org");
  assert.equal(address, "93.184.216.34");
  assert.deepEqual(await new dns.Resolver().resolve4("en.wikipedia.org"), [
    address,
  ]);
  const read = (path: string) =>
    new Promise<string>((resolve, reject) => {
      const req = https.request(
        {
          hostname: address,
          servername: "en.wikipedia.org",
          path,
          lookup() {
            throw Error("unexpected lookup");
          },
        },
        (response) => {
          let data = "";
          response
            .setEncoding("utf8")
            .on("data", (chunk) => (data += chunk))
            .on("end", () => resolve(data));
        },
      );
      req.on("error", reject).end();
    });
  assert.match(await read("/wiki/Kefir"), /<title>Kefir - Wikipedia/);
  // The viewer proxy pins plain HTTP with the name only in the host header.
  const plain = (hostname: string, Host: string) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      http
        .get({ hostname, path: "/wiki/Kefir", headers: { Host } }, resolve)
        .on("error", reject);
    });
  for (const response of [
    await plain(address, "en.wikipedia.org"),
    // A recorded name stays local whatever the header says.
    await plain("en.wikipedia.org", "example.test"),
  ]) {
    response.resume();
    assert.equal(response.statusCode, 200);
  }
  assert.match(
    await read("/wiki/Absent_fixture"),
    /https:\/\/en.wikipedia.org\/wiki\/Absent_fixture.*record-page.mjs/,
  );
});

test("the pictures of X posts and authors never come from the network", async (t) => {
  const liveFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(tmpdir(), "picture-preload-"));
  t.after(async () => {
    globalThis.fetch = liveFetch;
    await rm(dir, { recursive: true, force: true });
  });
  // Each process of a test backend starts with this file.
  await import(await Effect.runPromise(buildFakeOpenRouter(dir)));
  for (const url of [
    "https://pbs.twimg.com/profile_images/pmitu.jpg",
    "https://unavatar.io/twitter/pmitu",
  ]) {
    const { hostname, pathname } = new URL(url);
    const { address } = await dns.lookup(hostname);
    assert.equal(address, "93.184.216.34", url);
    const response = await new Promise<http.IncomingMessage>(
      (resolve, reject) => {
        // The backend connects to the address that it checked.
        https
          .get(
            { hostname: address, servername: hostname, path: pathname },
            resolve,
          )
          .on("error", reject);
      },
    );
    const body = Buffer.concat(await response.toArray());
    assert.equal(response.statusCode, 200, url);
    assert.equal(response.headers["content-type"], "image/webp");
    assert.equal(body.toString("latin1", 8, 12), "WEBP", url);
    const fetched = await fetch(url);
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), body, url);
  }
  assert.ok(isReplayHost("pbs.twimg.com"), "a browser gets the picture too");
});
