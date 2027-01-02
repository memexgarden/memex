const LOOPBACK_HOSTS = new Set([
  "",
  "127.0.0.1",
  "localhost",
  "::1",
  "0.0.0.0",
  "::",
]);

function normalizeHost(host) {
  return String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
}

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(normalizeHost(host));
}

function parseUrlHost(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    return normalizeHost(new URL(trimmed).hostname);
  } catch {
    return "";
  }
}

export function resolveExternalServices({ mode, env, pgHost, qdrantUrl }) {
  // Local development always runs its own native binaries, never containers.
  if (mode !== "self-hosted") {
    return {
      externalPostgres: false,
      externalQdrant: false,
      externalServices: [],
      qdrantHost: "127.0.0.1",
    };
  }
  const externalPostgres = !isLoopbackHost(pgHost);
  const qdrantHost = parseUrlHost(qdrantUrl) || "127.0.0.1";
  const externalQdrant =
    Boolean(env?.QDRANT_URL?.trim()) && !isLoopbackHost(qdrantHost);
  const externalServices = [
    ...(externalPostgres ? ["postgres"] : []),
    ...(externalQdrant ? ["qdrant"] : []),
  ];
  return {
    externalPostgres,
    externalQdrant,
    externalServices,
    qdrantHost: externalQdrant ? qdrantHost : "127.0.0.1",
  };
}
