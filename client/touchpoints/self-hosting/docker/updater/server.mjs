import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import process from "node:process";
import { createDockerClient } from "./docker-client.mjs";
import { createUpdaterEngine } from "./engine.mjs";
import { readUpdaterTrust, validateUpdateRequestBody } from "./manifest.mjs";
import { ensureContainerSecrets } from "./secrets.mjs";

const MAX_BODY_BYTES = 16 * 1024;

function tokenMatches(headerValue, expectedToken) {
  if (typeof headerValue !== "string" || !headerValue.startsWith("Bearer ")) {
    return false;
  }
  const supplied = Buffer.from(headerValue.slice(7).trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (supplied.length !== expected.length || expected.length === 0) {
    return false;
  }
  return timingSafeEqual(supplied, expected);
}

function writeJson(response, status, body) {
  const payload = `${JSON.stringify(body)}\n`;
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload)),
    "cache-control": "no-store",
  });
  response.end(payload);
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_BODY_BYTES) {
        request.destroy();
        reject(new Error("Request body is too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Invalid JSON request body"));
      }
    });
    request.on("error", reject);
  });
}

export function createUpdaterServer({
  engine,
  token,
  expectedInstanceId = null,
}) {
  return http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://updater.local");
      if (request.method === "GET" && url.pathname === "/healthz") {
        writeJson(response, 200, { ok: true, service: "memex-updater" });
        return;
      }
      if (!tokenMatches(request.headers.authorization, token)) {
        writeJson(response, 401, { error: "unauthorized" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/status") {
        const status = await engine.getStatus();
        writeJson(response, 200, {
          ...status,
          running: engine.isRunning() || status.state === "running",
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/update") {
        const body = await readJsonBody(request);
        const validated = validateUpdateRequestBody(body, expectedInstanceId);
        const { started } = engine.startUpdate({
          requestedVersion: validated.version,
        });
        const status = await engine.getStatus();
        writeJson(response, started ? 202 : 200, {
          accepted: true,
          started,
          status,
        });
        return;
      }
      writeJson(response, 404, { error: "not_found" });
    } catch (error) {
      writeJson(response, 400, {
        error: "bad_request",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

async function resolveProjectIdentity(docker) {
  const explicitProject = process.env.MEMEX_COMPOSE_PROJECT?.trim();
  const hostname = os.hostname();
  try {
    const self = await docker.inspectContainer(hostname);
    return {
      selfContainerId: self.Id,
      projectName:
        explicitProject ||
        self.Config?.Labels?.["com.docker.compose.project"] ||
        "memex",
    };
  } catch {
    return {
      selfContainerId: null,
      projectName: explicitProject || "memex",
    };
  }
}

async function main() {
  const secretsDir = process.env.MEMEX_SECRETS_DIR || "/run/memex-secrets";
  const stateDir =
    process.env.MEMEX_UPDATER_STATE_DIR || "/var/lib/memex-updater";
  const configDir =
    process.env.MEMEX_UPDATER_CONFIG_DIR || "/etc/memex-updater";
  const port = Number(process.env.MEMEX_UPDATER_PORT || "8090");
  const host = process.env.MEMEX_UPDATER_HOST || "0.0.0.0";

  const secrets = await ensureContainerSecrets({
    secretsDir,
    env: process.env,
  });
  const docker = createDockerClient();
  const { selfContainerId, projectName } = await resolveProjectIdentity(docker);
  const trust = readUpdaterTrust(configDir, process.env);
  const engine = createUpdaterEngine({
    docker,
    trust,
    stateDir,
    projectName,
    selfContainerId,
    memexBaseUrl: process.env.MEMEX_UPDATER_MEMEX_URL || "http://memex:8080",
  });
  await engine.reconcileOnStartup();

  const server = createUpdaterServer({
    engine,
    token: secrets.updaterToken,
  });
  server.listen(port, host, () => {
    process.stdout.write(
      `[memex-updater] Listening on ${host}:${port} for Compose project ${projectName}\n`,
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(
      `[memex-updater] Startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
