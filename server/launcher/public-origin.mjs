import { Effect } from "effect";
import { Resolver } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { URL } from "node:url";
import { io } from "./io.mjs";

export const DEFAULT_PUBLIC_ORIGIN = "http://localhost:8088";

export function parsePublicOrigin(value) {
  const origin = new URL(String(value ?? ""));
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if (origin.protocol !== "https:" && !(local && origin.protocol === "http:")) {
    throw new Error("Public instances require an HTTPS origin");
  }
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error("Use the server's root URL without credentials or a path");
  }
  return { publicOrigin: origin.origin, local };
}

export function buildOriginEnvironment(value) {
  const { publicOrigin, local } = parsePublicOrigin(value);
  const { port } = new URL(publicOrigin);
  return {
    SITE_URL: publicOrigin,
    MEMEX_PUBLIC_ORIGIN: publicOrigin,
    MEMEX_PUBLIC_API_URL: publicOrigin,
    MEMEX_PUBLIC_PROXY_SITE_ADDRESS: publicOrigin,
    MEMEX_CADDY_SITE_ADDRESS: publicOrigin,
    MEMEX_UPDATE_HELP_URL: `${publicOrigin}/dashboard?settings=admin`,
    MEMEX_HTTP_PORT: local ? port || "80" : "80",
    MEMEX_HTTPS_PORT: local ? "8443" : port || "443",
  };
}

// Only complete DNS names. Never extrapolate a provider URL from an app name.
function isPublicHostname(name) {
  return (
    name.length <= 253 &&
    name.includes(".") &&
    !isIP(name) &&
    !/\.(?:arpa|example|internal|invalid|local|localdomain|localhost|onion|test|\d+)$/i.test(
      name,
    ) &&
    name
      .split(".")
      .every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))
  );
}

function assignedDomain(value) {
  const name = value
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/\/$/, "");
  if (!isPublicHostname(name)) return;
  const url = URL.parse(`https://${name}`);
  if (url && url.hostname === name.toLowerCase()) return url.origin;
}

export function domainOrigin(value) {
  const origin = assignedDomain(value);
  if (!origin) {
    throw new Error("Use a full domain name, such as memex.example.com");
  }
  return origin;
}

// Exclude private, shared, documentation, benchmarking and reserved networks.
const nonPublic = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  nonPublic.addSubnet(address, prefix);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
nonPublic.addSubnet("2001::", 23, "ipv6");
nonPublic.addSubnet("2001:db8::", 32, "ipv6");
nonPublic.addSubnet("2002::", 16, "ipv6");
nonPublic.addSubnet("3fff::", 20, "ipv6");

export function isPublicAddress(address) {
  if (isIP(address) === 4) return !nonPublic.check(address);
  return (
    isIP(address) === 6 &&
    globalV6.check(address, "ipv6") &&
    !nonPublic.check(address, "ipv6")
  );
}

// Query DNS, bypassing the server's own /etc/hosts. An unrelated AAAA record
// can route clients and ACME challenges away even when the A record matches.
function resolveName(name) {
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  return Effect.all(
    ["resolve4", "resolve6"].map((method) =>
      io(() => resolver[method](name)).pipe(
        Effect.catch((error) =>
          error.code === "ENODATA" || error.code === "ENOTFOUND"
            ? Effect.succeed([])
            : Effect.fail(error),
        ),
      ),
    ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((records) => records.flat()));
}

export const discoverPublicOrigin = Effect.fnUntraced(function* (
  env,
  host = hostname(),
  interfaces = networkInterfaces(),
  resolve = resolveName,
) {
  for (const assigned of [env.RAILWAY_PUBLIC_DOMAIN, env.RENDER_EXTERNAL_URL]) {
    const origin = assignedDomain(assigned ?? "");
    if (origin) return origin;
  }

  const addresses = new Set(
    Object.values(interfaces)
      .flat()
      .filter(
        (entry) => entry && !entry.internal && isPublicAddress(entry.address),
      )
      .map((entry) => entry.address),
  );
  const assignedHost = isPublicHostname(host) && assignedDomain(host);
  if (addresses.size && assignedHost) {
    const records = yield* resolve(host).pipe(
      Effect.mapError(
        () =>
          new Error(
            `DNS lookup failed for ${host}. Retry the installer or specify the server address with --url.`,
          ),
      ),
    );
    if (records.length && records.every((address) => addresses.has(address))) {
      return assignedHost;
    }
  }

  // Never pick an arbitrary address on a multi-homed server or discover a
  // shared NAT exit via an external "what is my IP" service.
  const v4 = [...addresses].filter((address) => isIP(address) === 4);
  if (v4.length === 1) return `https://${v4[0]}`;
  if (addresses.size === 1) return `https://[${[...addresses][0]}]`;
  return DEFAULT_PUBLIC_ORIGIN;
});
