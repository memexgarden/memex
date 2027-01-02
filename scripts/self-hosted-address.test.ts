import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Effect } from "effect";
import { applySelfHostedGatewayProxy } from "../server/launcher/caddy.mjs";
import {
  DEFAULT_PUBLIC_ORIGIN,
  discoverPublicOrigin,
  domainOrigin,
  parsePublicOrigin,
} from "../server/launcher/public-origin.mjs";
import { parseEnvFile } from "../server/launcher/storage-environment.mjs";

// Captured A and AAAA responses for one.one.one.one. No external lookup or
// connection to these addresses takes place during a test.
const host = "one.one.one.one";
const records = [
  "1.1.1.1",
  "1.0.0.1",
  "2606:4700:4700::1111",
  "2606:4700:4700::1001",
];
const [v4, secondV4, v6] = records;

function discover(addresses: string[], env = {}, name = host) {
  return Effect.runPromise(
    discoverPublicOrigin(
      env,
      name,
      { eth0: addresses.map((address) => ({ address, internal: false })) },
      (query: string) => {
        assert.equal(query, host);
        return Effect.succeed(records);
      },
    ),
  );
}

test("prefer the provider's domain, then a DNS name pointing only at this server", async () => {
  const provider = new URL("https://memex.garden");
  assert.equal(
    await discover(records, { RAILWAY_PUBLIC_DOMAIN: provider.hostname }),
    provider.origin,
  );
  assert.equal(
    await discover([], { RENDER_EXTERNAL_URL: provider.href }),
    provider.origin,
  );
  assert.equal(await discover(records), `https://${host}`);
  assert.equal(
    await discover([], { RENDER_EXTERNAL_URL: "http://memex.garden" }),
    DEFAULT_PUBLIC_ORIGIN,
  );
  // The DNS name has other records which do not belong to this machine.
  assert.equal(await discover([v4, v6]), `https://${v4}`);
  assert.equal(await discover([v6], {}, "localhost"), `https://[${v6}]`);
});

test("a resolver outage requires retry or an explicit address before choosing a public IP", async () => {
  const interfaces = { eth0: [{ address: v4, internal: false }] };
  await assert.rejects(
    Effect.runPromise(
      discoverPublicOrigin({}, host, interfaces, () =>
        Effect.fail(new Error("ETIMEOUT")),
      ),
    ),
    /DNS lookup failed.*Retry.*--url/,
  );
  assert.equal(
    await Effect.runPromise(
      discoverPublicOrigin({}, host, interfaces, () => Effect.succeed([])),
    ),
    `https://${v4}`,
  );
});

test("shared, private, ambiguous or non-routable addresses stay on localhost", async () => {
  for (const addresses of [
    [],
    [v4, secondV4],
    ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.0.1", "100.64.0.1"],
    [
      "::1",
      "fe80::1",
      "fc00::1",
      "2001:db8::1",
      "192.0.2.1",
      "169.254.169.254",
    ],
  ]) {
    assert.equal(await discover(addresses), DEFAULT_PUBLIC_ORIGIN);
  }
  for (const address of [
    "http://memex.garden",
    "file://localhost",
    "https://user@memex.garden",
    "https://memex.garden/auth",
  ]) {
    assert.throws(() => parsePublicOrigin(address));
  }
  for (const domain of [
    v4,
    "localhost",
    "http://memex.garden",
    "memex.garden:443",
    "memex.garden/extra",
  ]) {
    assert.throws(() => domainOrigin(domain));
  }
});

function temporaryInstall(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "memex-domain-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const envFile = path.join(root, "owner's config.env");
  const setup = path.resolve("client/touchpoints/self-hosting");
  // The release ships its executable under bin/ and its configuration code
  // under client/. Keep the same layout for the printed recovery command.
  const cli = path.join(root, "bin/memex");
  mkdirSync(path.dirname(cli));
  copyFileSync(path.join(setup, "bin/memex"), cli);
  chmodSync(cli, 0o755);
  symlinkSync(path.resolve("client"), path.join(root, "client"), "dir");
  const env = {
    PATH: process.env.PATH,
    MEMEX_ENV_FILE: envFile,
    MEMEX_INSTALL_DIR: root,
    MEMEX_NODE_BIN: process.execPath,
    RAILWAY_PUBLIC_DOMAIN: host,
    MEMEX_MAX_EXTENSION_VERSION: "null",
  };
  const provision = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [
        path.join(setup, "setup/configure.mjs"),
        "--env-path",
        envFile,
        "--home",
        root,
        "--install-root",
        root,
        ...args,
      ],
      { env, encoding: "utf8" },
    );
  const configure = (...args: string[]) => provision("--detect-url", ...args);
  const setDomain = (domain: string) =>
    execFileSync("sh", [path.join(setup, "bin/memex"), "set-domain", domain], {
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  const read = () => parseEnvFile(readFileSync(envFile, "utf8"));
  const setupLink = () =>
    execFileSync("sh", [path.join(setup, "bin/memex"), "setup"], {
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const recover = (output: string) => {
    const command = /run (sudo .+? setup)(?: in a private terminal|\.)/.exec(
      output,
    )?.[1];
    assert.ok(command);
    // Exercise the printed command without inherited MEMEX_ENV_FILE or
    // privileges. The temporary installation belongs to the test process.
    return execFileSync("sh", ["-c", `sudo() { "$@"; }\n${command}`], {
      env: { PATH: env.PATH, MEMEX_NODE_BIN: env.MEMEX_NODE_BIN },
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  };
  return {
    provision,
    configure,
    setDomain,
    read,
    setupLink,
    setup,
    env,
    recover,
  };
}

test("publishing an unclaimed localhost installation requires a private setup link", (t) => {
  const { configure, read, setDomain, setupLink, recover } =
    temporaryInstall(t);
  configure("--url", DEFAULT_PUBLIC_ORIGIN);
  const local = read();
  assert.equal(local.MEMEX_SETUP_TOKEN, undefined);
  const output = setDomain(host);
  const published = read();
  assert.equal(published.JWT_SECRET, local.JWT_SECRET);
  assert.ok(published.MEMEX_SETUP_TOKEN);
  assert.equal(output.includes(published.MEMEX_SETUP_TOKEN), false);
  assert.equal(recover(output), setupLink());
  const link = new URL(setupLink());
  assert.equal(link.origin, published.MEMEX_PUBLIC_ORIGIN);
  assert.equal(link.searchParams.get("token"), published.MEMEX_SETUP_TOKEN);
});

function completeInstallation(
  { env, setup }: ReturnType<typeof temporaryInstall>,
  { terminal = false, hidden = false, nonInteractive = false } = {},
) {
  // Run the two installer steps that reuse an env file and report the URL.
  // Never run package installation, root commands or service restarts.
  const source = readFileSync(path.join(setup, "install.sh"), "utf8");
  const start = source.indexOf("configure_instance() {");
  const end = source.indexOf("\nmain() {");
  assert.ok(start > 0 && end > start);
  const script = path.join(env.MEMEX_INSTALL_DIR, "complete.sh");
  writeFileSync(
    script,
    `set -eu
    os=Linux
    non_interactive=${nonInteractive}
    public_url=
    env_file="$MEMEX_ENV_FILE"
    install_dir="$MEMEX_INSTALL_DIR"
    node_bin="$MEMEX_NODE_BIN"
    say() { printf '%s\\n' "$*"; }
    as_install_owner() { "$@"; }
    as_service_user() { "$@"; }
    ${source.slice(start, end)}
    configure_instance
    open_setup_page
  `,
  );
  const ptyArgs =
    process.platform === "darwin"
      ? ["-q", "/dev/null", "sh", script]
      : ["-qec", 'sh "$MEMEX_INSTALL_DIR/complete.sh"', "/dev/null"];
  return execFileSync(
    terminal ? "script" : "sh",
    terminal ? ptyArgs : [script],
    {
      env: { ...env, MEMEX_HIDE_SETUP_LINK: String(hidden) },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    },
  );
}

test("unattended and recorded terminals hide the private link, an ordinary terminal shows it", (t) => {
  const instance = temporaryInstall(t);
  instance.configure("--url", `https://${host}`);
  const { MEMEX_SETUP_TOKEN: token } = instance.read();
  assert.ok(token);
  for (const options of [
    {},
    { terminal: true, hidden: true },
    { terminal: true, hidden: false },
  ]) {
    const output = completeInstallation(instance, options);
    assert.equal(
      output.includes(token),
      Boolean(options.terminal && !options.hidden),
    );
    assert.equal(instance.recover(output), instance.setupLink());
  }
});

test("reusing an unclaimed public env file protects setup and preserves every existing setting", (t) => {
  for (const nonInteractive of [true, false]) {
    const instance = temporaryInstall(t);
    instance.provision("--url", `https://${host}`);
    const original = instance.read();
    assert.equal(original.MEMEX_SETUP_TOKEN, undefined);
    const output = completeInstallation(instance, {
      nonInteractive,
      terminal: true,
    });
    const { MEMEX_SETUP_TOKEN: token, ...preserved } = instance.read();
    assert.ok(token);
    assert.deepEqual(preserved, original);
    assert.equal(output.includes(token), !nonInteractive);
    const link = new URL(instance.recover(output));
    assert.equal(link.searchParams.get("token"), token);
  }
});

test("configure and set-domain preserve the instance and only change its public address", (t) => {
  const { configure, setDomain, read, setupLink, env } = temporaryInstall(t);
  const output = configure();
  const original = read();
  assert.equal(original.MEMEX_MAX_EXTENSION_VERSION, undefined);
  assert.ok(original.MEMEX_SETUP_TOKEN);
  assert.equal(output.includes(original.MEMEX_SETUP_TOKEN), false);
  const link = new URL(setupLink());
  assert.equal(link.origin, original.MEMEX_PUBLIC_ORIGIN);
  assert.equal(link.pathname, "/api/setup/start");
  assert.equal(link.searchParams.get("token"), original.MEMEX_SETUP_TOKEN);
  configure();
  assert.equal(setupLink(), link.href);
  assert.equal(original.MEMEX_PUBLIC_ORIGIN, `https://${host}`);
  assert.ok(original.MEMEX_BACKUP_PASSPHRASE_FILE);
  const recovery = readFileSync(original.MEMEX_BACKUP_PASSPHRASE_FILE);
  configure("--url", DEFAULT_PUBLIC_ORIGIN);
  configure();
  const local = read();
  assert.equal(local.MEMEX_PUBLIC_ORIGIN, DEFAULT_PUBLIC_ORIGIN);
  assert.equal(local.JWT_SECRET, original.JWT_SECRET);
  assert.throws(() => setDomain("http://memex.garden"));
  assert.deepEqual(read(), local);
  assert.match(setDomain(host), /systemctl restart memex\.target/);
  assert.deepEqual(read(), original);
  assert.deepEqual(
    readFileSync(original.MEMEX_BACKUP_PASSPHRASE_FILE),
    recovery,
  );
  assert.equal(statSync(env.MEMEX_ENV_FILE).mode & 0o777, 0o600);
});

test("the native gateway uses loopback for local access and short-lived ACME only for public IPs", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-proxy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { programs } = JSON.parse(
    readFileSync("server/launcher/manifest.json", "utf8"),
  );
  const caddy = path.resolve(
    ".cache/native-backend/programs/caddy",
    programs.caddy.version,
    `${process.platform}-${process.arch}`,
    "caddy",
  );
  for (const address of [
    DEFAULT_PUBLIC_ORIGIN,
    `https://${host}`,
    `https://${v4}`,
    `https://[${v6}]`,
  ]) {
    const gateway: {
      env: Record<string, string>;
      beforeStart?: () => Effect.Effect<unknown, unknown>;
    } = { env: {} };
    applySelfHostedGatewayProxy(
      gateway,
      {
        repoRoot: process.cwd(),
        stateDir: root,
        dataDir: root,
        env: { MEMEX_CADDY_SITE_ADDRESS: address },
        credentials: { authGatewaySecret: randomUUID() },
      },
      3210,
    );
    assert.ok(gateway.beforeStart);
    await Effect.runPromise(gateway.beforeStart());
    const config = gateway.env.MEMEX_GATEWAY_CADDYFILE;
    const source = readFileSync(config, "utf8");
    const filterBlocks = [
      ...source.matchAll(/format filter \{[\s\S]*?wrap json/g),
    ].map((match) => match[0]);
    assert.equal(filterBlocks.length, 3);
    const requiredDeletedHeaders = [
      "request>headers>X-Memex-Key",
      "request>headers>X-Api-Key",
      "request>headers>Apikey",
      "request>headers>Authorization",
      "request>headers>Proxy-Authorization",
      "request>headers>Cookie",
      "request>headers>X-Provider-Runtime-Token",
      "request>headers>X-Agent-Service-Token",
      "request>headers>X-Background-Worker-Token",
      "request>headers>X-Memex-User-Jwt",
      "request>headers>X-Memex-Storage-Gateway-Secret",
      "request>headers>X-Memex-Auth-Gateway-Secret",
      "request>headers>X-Memex-Migration-Worker-Token",
      "request>headers>X-Memex-Migration-Source-Key",
      "request>headers>X-Upstream-Bearer-Token",
      "request>headers>X-Groq-Api-Key",
      "resp_headers>Set-Cookie",
      "resp_headers>Set-Auth-Token",
    ];
    for (const block of filterBlocks) {
      for (const headerField of requiredDeletedHeaders) {
        assert.ok(
          block.includes(`${headerField} delete`),
          `Missing "${headerField} delete" in Caddy filter block:\n${block}`,
        );
      }
    }
    assert.ok(filterBlocks[0]!.includes('request>uri regexp "[?#].*$" ""'));
    for (const siteBlock of filterBlocks.slice(1)) {
      assert.match(siteBlock, /request>uri query \{[\s\S]*?\bdelete key\b/);
      assert.match(siteBlock, /request>uri query \{[\s\S]*?\bdelete apikey\b/);
      assert.match(siteBlock, /request>uri query \{[\s\S]*?\bdelete token\b/);
    }
    const isIp = address.includes(v4) || address.includes(v6);
    assert.equal(source.includes("default_sni"), isIp);
    assert.equal(
      gateway.env.MEMEX_CADDY_SITE_OPTIONS.includes("profile shortlived"),
      isIp,
    );
    assert.ok(source.includes("default_bind 127.0.0.1"));
    assert.equal(
      gateway.env.MEMEX_CADDY_SITE_OPTIONS.includes('bind ""'),
      address !== DEFAULT_PUBLIC_ORIGIN,
    );
    if (!existsSync(caddy)) continue;
    // Adapt the complete merged file offline when the pinned launcher binary
    // is available. This never starts a listener or requests a certificate.
    const adapted = execFileSync(
      caddy,
      ["adapt", "--config", config, "--adapter", "caddyfile"],
      {
        encoding: "utf8",
        stdio: "pipe",
        env: {
          ...gateway.env,
          ...Object.fromEntries(
            ["AUTH", "REST", "REALTIME", "STORAGE", "FUNCTIONS"].map(
              (service) => [
                `MEMEX_GATEWAY_${service}_UPSTREAM`,
                gateway.env.MEMEX_SERVER_UPSTREAM,
              ],
            ),
          ),
        },
      },
    );
    const { apps } = JSON.parse(adapted);
    if (isIp) {
      const [{ subjects, issuers }] = apps.tls.automation.policies;
      assert.deepEqual(subjects, [address.includes(v4) ? v4 : v6]);
      assert.equal(issuers[0].profile, "shortlived");
      assert.equal(
        issuers[0].ca,
        "https://acme-v02.api.letsencrypt.org/directory",
      );
    }
    assert.match(adapted, /"127\.0\.0\.1:8000"/);
    if (address === DEFAULT_PUBLIC_ORIGIN) {
      assert.match(adapted, /"127\.0\.0\.1:8088"/);
    } else {
      assert.match(adapted, /":443"/);
    }
  }
});
