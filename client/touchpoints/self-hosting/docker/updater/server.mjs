import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import process from "node:process";
import { createDockerClient } from "./docker-client.mjs";
import { createUpdaterEngine } from "./engine.mjs";
import {
  ManifestError,
  readUpdaterTrust,
  validateUpdateRequestBody,
} from "./manifest.mjs";
import { ensureContainerSecrets } from "./secrets.mjs";

const MAX_BODY_BYTES = 16 * 1024;

class StartupError extends Error {
  constructor(message) {
    super(message);
    this.name = "StartupError";
  }
}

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
        reject(
          new ManifestError("body_too_large", "Request body is too large"),
        );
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
        reject(new ManifestError("invalid_json", "Invalid JSON request body"));
      }
    });
    request.on("error", () => {
      reject(new ManifestError("body_read_failed", "Could not read request"));
    });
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
          requestId: validated.requestId,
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
      if (error instanceof ManifestError) {
        writeJson(response, 400, {
          error: error.code,
          message: error.message,
        });
        return;
      }
      writeJson(response, 500, {
        error: "internal_error",
        message: "Updater request failed",
      });
    }
  });
}

export async function resolveProjectIdentity(
  docker,
  { env = process.env, hostname = os.hostname() } = {},
) {
  const explicitProject = env.MEMEX_COMPOSE_PROJECT?.trim() || "";
  try {
    const self = await docker.inspectContainer(hostname);
    const labelProject =
      self?.Config?.Labels?.["com.docker.compose.project"]?.trim() || "";
    if (explicitProject && labelProject && explicitProject !== labelProject) {
      throw new StartupError(
        "MEMEX_COMPOSE_PROJECT does not match the updater container project label",
      );
    }
    const projectName = explicitProject || labelProject;
    if (!projectName) {
      throw new StartupError(
        "Updater container is missing a Compose project label",
      );
    }
    return {
      selfContainerId: self.Id,
      projectName,
    };
  } catch (error) {
    if (error instanceof StartupError) {
      throw error;
    }
    if (explicitProject) {
      return {
        selfContainerId: null,
        projectName: explicitProject,
      };
    }
    throw new StartupError(
      "Could not verify the updater Compose project identity from Docker or MEMEX_COMPOSE_PROJECT",
    );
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
    const safeMessage =
      error instanceof StartupError || error instanceof ManifestError
        ? error.message
        : "Unexpected updater startup error";
    process.stderr.write(`[memex-updater] Startup failed: ${safeMessage}\n`);
    process.exitCode = 1;
  });
}
