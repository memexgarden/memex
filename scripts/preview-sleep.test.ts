import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import test from "node:test";
import { opensPreview, waitForPreviewVisit } from "./dev/preview-sleep.mjs";

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

test("only an opened page starts a sleeping preview", () => {
  assert.equal(opensPreview({ "sec-fetch-mode": "navigate" }), true);
  // curl and other tools.
  assert.equal(opensPreview({ accept: "*/*" }), true);
  assert.equal(
    opensPreview({ "sec-fetch-mode": "cors", accept: "text/html" }),
    true,
  );
  assert.equal(
    opensPreview({ "sec-fetch-mode": "cors", accept: "*/*" }),
    false,
  );
  // The hot-reload connection of a tab that is still open.
  assert.equal(
    opensPreview({ "sec-fetch-mode": "websocket", upgrade: "websocket" }),
    false,
  );
});

test(
  "a visitor of a sleeping preview gets the web app",
  { timeout: 20_000 },
  async (t) => {
    const port = await freePort();
    const url = `http://localhost:${port}/notes?tab=1`;
    const visit = waitForPreviewVisit(port);
    let isVisited = false;
    void visit.then(() => {
      isVisited = true;
    });

    // The hot-reload check of an open tab.
    const background = await fetch(url);
    assert.equal(background.status, 503);
    assert.equal(isVisited, false);

    const page = fetch(url, { headers: { accept: "text/html" } });
    const openWebApp = await visit;
    const webApp = createHttpServer((request, response) =>
      response.end(`web app ${request.url}`),
    ).listen(port);
    t.after(() => webApp.close());
    await once(webApp, "listening");
    openWebApp();

    assert.equal(await (await page).text(), "web app /notes?tab=1");
  },
);
