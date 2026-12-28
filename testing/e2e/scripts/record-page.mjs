import { existsSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { recordingName, recordingUrl } from "../page-recordings.ts";
import { cleanPage } from "./clean-page.mjs";

const queue = new Set(process.argv.slice(2).map(recordingUrl));
for (const url of queue) {
  const { hostname, pathname } = new URL(url);
  const wiki = hostname.endsWith(".wikipedia.org");
  const name = recordingName(url);
  const file = (suffix) =>
    new URL("../captures/pages/" + name + suffix, import.meta.url);
  if (existsSync(file(".json"))) continue;
  await setTimeout(2000);
  const headers = {
    "user-agent": "MemexFixtureRecorder/1.0 (+https://memex.garden)",
    "accept-encoding": "identity",
  };
  const res = await fetch(url, { headers, redirect: "manual" });
  console.log(res.status, url);
  const location = res.headers.get("location");
  if (res.status >= 400 || (!res.ok && !location)) throw Error(res.statusText);
  if (location) queue.add(recordingUrl(new URL(location, url).href));
  const type = res.headers.get("content-type") ?? "";
  let body = Buffer.from(await res.arrayBuffer());
  // A Wikipedia article and a style file stay unchanged.
  const cleaned = !wiki && /html|javascript|json/.test(type);
  if (cleaned) body = Buffer.from(cleanPage(body.toString(), url));
  const revision =
    wiki && pathname.startsWith("/wiki/") && !location
      ? body
          .toString()
          .match(/"wgRevisionId":(\d+)|Special:Redirect\/revision\/(\d+)/)
          ?.slice(1)
          .find(Boolean)
      : undefined;
  if (wiki && pathname.startsWith("/wiki/") && !location && !revision)
    throw Error("No revision");
  const provenance = {
    source: revision
      ? "https://" + hostname + "/w/index.php?oldid=" + revision
      : url,
    provider: hostname,
    capturedAt: new Date().toISOString(),
    license:
      wiki && pathname.startsWith("/wiki/")
        ? "https://creativecommons.org/licenses/by-sa/4.0/"
        : process.env.PAGE_LICENSE,
    redactions: [
      "Only public content and redirect headers retained",
      ...(cleaned ? ["API keys and scripts of other hosts removed"] : []),
    ],
  };
  if (!provenance.license) throw Error("Set PAGE_LICENSE");
  const suffix =
    {
      "application/javascript": ".js.gz",
      "application/json": ".json.gz",
      "application/pdf": ".pdf.gz",
      "text/css": ".css.gz",
      "text/javascript": ".js.gz",
    }[type.split(";")[0]] ??
    (type.startsWith("image/") ? ".image.gz" : ".html.gz");
  const response = {
    status: res.status,
    headers: Object.fromEntries(
      [...res.headers].filter(([key]) =>
        [
          "access-control-allow-origin",
          "content-type",
          "content-language",
          "last-modified",
          "location",
        ].includes(key),
      ),
    ),
    gzipBodyFile: name + suffix,
  };
  writeFileSync(file(suffix), gzipSync(body, { level: 9 }));
  writeFileSync(
    file(".json"),
    JSON.stringify(
      { provenance, request: { method: "GET", url, headers }, response },
      null,
      2,
    ) + "\n",
  );
}
