import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createFakeSystemdBin } from "./self-hosted-cli-fixture.ts";

test("redact removes Caddy JSON secret headers and query tokens from existing logs", (t) => {
  const { root, writeTool, runMemex } = createFakeSystemdBin(t, [
    { id: "memex.target", active: "active", sub: "active" },
    { id: "memex-gateway.service", active: "active", sub: "running", pid: 55 },
  ]);
  const fakeValues = [
    "fake-provider-tok-01",
    "fake-memex-key-02",
    "fake-x-api-key-03",
    "fake-apikey-04",
    "fake-bearer-05",
    "fake-basic-06",
    "fake-proxy-07",
    "fake-cookie-a-08",
    "fake-cookie-b-09",
    "fake-set-cookie-10",
    "fake-set-auth-11",
    "fake-agent-tok-12",
    "fake-worker-tok-13",
    "fake-user-jwt-14",
    "fake-storage-sec-15",
    "fake-auth-sec-16",
    "fake-mig-worker-17",
    "fake-mig-source-18",
    "fake-upstream-tok-19",
    "fake-groq-key-20",
    "fake-ws-key-21",
    "fake-plain-provider-22",
    "fake-no-space-23",
    "fake-quoted-24",
    "fake-plain-cookie-25",
    "fake-plain-cookie-26",
    "fake-unquoted-27",
    "fake-brackets-28",
    "fake-named-bearer-29",
    "fake-lowercase-bearer-30",
  ];
  const sampleLogs = [
    JSON.stringify({
      msg: "handled request",
      status: 200,
      request: {
        uri: "/api/v1/realtime/websocket?key=fake-ws-key-21&vsn=1.0.0",
        headers: {
          "X-Provider-Runtime-Token": ["fake-provider-tok-01"],
          "X-Memex-Key": ["fake-memex-key-02"],
          "X-Api-Key": ["fake-x-api-key-03"],
          Apikey: ["fake-apikey-04"],
          Authorization: ["Bearer fake-bearer-05"],
          "Proxy-Authorization": ["Basic fake-proxy-07"],
          Cookie: ["session=fake-cookie-a-08; csrf=fake-cookie-b-09"],
          "X-Agent-Service-Token": ["fake-agent-tok-12"],
          "X-Background-Worker-Token": ["fake-worker-tok-13"],
          "X-Memex-User-Jwt": ["fake-user-jwt-14"],
          "X-Memex-Storage-Gateway-Secret": ["fake-storage-sec-15"],
          "X-Memex-Auth-Gateway-Secret": ["fake-auth-sec-16"],
          "X-Memex-Migration-Worker-Token": ["fake-mig-worker-17"],
          "X-Memex-Migration-Source-Key": ["fake-mig-source-18"],
          "X-Upstream-Bearer-Token": ["fake-upstream-tok-19"],
          "X-Groq-Api-Key": ["fake-groq-key-20"],
        },
      },
      resp_headers: {
        "Set-Cookie": ["session=fake-set-cookie-10"],
        "Set-Auth-Token": ["fake-set-auth-11"],
      },
    }),
    JSON.stringify({
      request: {
        headers: { Authorization: ["Basic fake-basic-06"] },
      },
    }),
    "debug header X-Provider-Runtime-Token: fake-plain-provider-22 path=/api/v1/functions/index-chat-thread",
    "X-Api-Key:fake-no-space-23",
    'X-Api-Key: "fake-quoted-24"',
    '"x-api-key" : fake-unquoted-27',
    'X-Api-Key: "[fake-brackets-28]"',
    '"Authorization": Bearer fake-named-bearer-29',
    "authorization: bearer fake-lowercase-bearer-30",
    '{"id":"no-login","Authorization":null}',
    "Cookie: session=fake-plain-cookie-25; csrf=fake-plain-cookie-26",
  ].join("\n");

  const logFixture = path.join(root, "journal-fixture.txt");
  writeFileSync(logFixture, `${sampleLogs}\n`);
  writeTool("journalctl", `cat ${JSON.stringify(logFixture)}`);

  const logsOut = runMemex("logs", "gateway");
  const bundle = path.join(root, "support-redacted.tar.gz");
  runMemex("diagnostics", bundle);
  const extracted = path.join(root, "extracted-redacted");
  mkdirSync(extracted);
  execFileSync("tar", ["-xzf", bundle, "-C", extracted]);
  const bundleLogs = readFileSync(path.join(extracted, "logs.txt"), "utf8");

  for (const output of [logsOut, bundleLogs]) {
    for (const value of fakeValues) {
      assert.equal(
        output.includes(value),
        false,
        `Redacted output leaked fake value "${value}":\n${output}`,
      );
    }
    assert.match(output, /"status":200/);
    assert.match(output, /^\{"id":"no-login","Authorization":null\}$/m);
    assert.match(output, /vsn=1\.0\.0/);
  }
});

test("logs hide a secret header in every form and stay readable", (t) => {
  const { root, writeTool, runMemex } = createFakeSystemdBin(t, [
    { id: "memex.target", active: "active", sub: "active" },
  ]);
  const lines: string[] = [];
  for (const name of ["X-Api-Key", "authorization", "Set-Cookie"])
    for (const separator of [":", ": ", '":', '" : '])
      for (const scheme of ["", "Bearer ", "bearer ", "Basic "])
        for (const [open, close] of [
          ["", ""],
          ['"', '"'],
          ["'", "'"],
          ["[", "]"],
          ['["', '"]'],
          ['[ "', '" ]'],
          ['"[', ']"'],
          ["{", "}"],
        ])
          lines.push(
            `${separator.startsWith('"') ? '"' : ""}${name}${separator}${open}${scheme}fake-value${close}`,
          );
  const json = [
    { status: 403, Authorization: null },
    { "X-Api-Key": ["fake-value", "fake-value"], status: 403 },
    { Cookie: ["a=fake-value; b=fake-value"], status: 403 },
    { openRouterApiKey: "fake-value", hasCookie: false, status: 403 },
    { "X-Forwarded-Authorization": ["Basic fake-value"], status: 403 },
    { "https://host/setup?token=fake-value": 1, status: 403 },
    { "request.headers.Authorization": "Basic fake-value", status: 403 },
    { "headers.Cookie[0]": "a=fake-value", status: 403 },
    { message: "missing Authorization:", status: 403 },
    { message: "X-Api-Key: [fake-value]", status: 403 },
    { message: 'sent {"Cookie":["a=fake-value"]}', status: 403 },
  ].map((entry) => JSON.stringify(entry));
  lines.push(
    "Cookie: [prefs=[]; session=fake-value]",
    `Dec 31 10:00:00 host caddy[55]: ${json[1]}`,
    'MEMEX_ADMIN_EMAILS="fake-value@example.test,other@example.test"',
    "MEMEX_SETUP_TOKEN=fake-value\r",
    "Authorization: Basic fake-value\r",
    'PGRST_JWT_SECRET={"keys":[{"kty":"oct","k":"fake-value"}]}',
    "X-Forwarded-Authorization: Basic fake-value",
  );
  json.push('{"id":9223372036854775807,"status":403}');
  lines.push('[{"Authorization":"Basic fake-value","status":403}]');
  const logFixture = path.join(root, "journal-forms.txt");
  writeFileSync(logFixture, `${[...lines, ...json].join("\n")}\n`);
  writeTool("journalctl", `cat ${JSON.stringify(logFixture)}`);

  const output = runMemex("logs", "gateway").trimEnd().split("\n");
  assert.equal(output.length, lines.length + json.length);
  for (const [index, line] of output.entries())
    assert.doesNotMatch(line, /fake-value/, lines[index]);
  for (const line of output.slice(-json.length))
    assert.equal(JSON.parse(line).status, 403);
  assert.match(output.join("\n"), /"hasCookie":false/);
  assert.match(
    output.join("\n"),
    /^\[\{"Authorization":"\[REDACTED\]","status":403\}\]$/m,
  );
  assert.match(output.join("\n"), /"id":9223372036854775807,/);
  assert.match(output.join("\n"), /caddy\[55\]: \{.*"status":403\}/);
});
