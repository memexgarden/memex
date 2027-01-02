import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

export class DockerApiError extends Error {
  constructor(code, message, { status = null } = {}) {
    super(message);
    this.name = "DockerApiError";
    this.code = code;
    this.status = status;
  }
}

function assertPullStreamSucceeded(buffer) {
  const text = Buffer.isBuffer(buffer)
    ? buffer.toString("utf8")
    : String(buffer ?? "");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed?.error || parsed?.errorDetail) {
      throw new DockerApiError(
        "image_pull_failed",
        "Docker daemon reported an error while pulling the verified image",
      );
    }
  }
}

export function createDockerClient({
  socketPath = process.env.MEMEX_DOCKER_SOCKET || "/var/run/docker.sock",
  apiVersion = "v1.44",
} = {}) {
  function request(
    method,
    route,
    { body, timeoutMs = 60_000, raw = false } = {},
  ) {
    return new Promise((resolve, reject) => {
      const payload =
        body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
      const headers = payload
        ? {
            "content-type": "application/json",
            "content-length": String(payload.length),
          }
        : undefined;
      const req = http.request(
        {
          socketPath,
          method,
          path: `/${apiVersion}${route}`,
          headers,
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const buffer = Buffer.concat(chunks);
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              if (raw || buffer.length === 0) {
                resolve({ status, body: buffer });
                return;
              }
              const text = buffer.toString("utf8");
              try {
                resolve({ status, body: JSON.parse(text) });
              } catch {
                resolve({ status, body: text });
              }
              return;
            }
            reject(
              new DockerApiError(
                "docker_api_error",
                `Docker API ${method} request failed with HTTP ${status}`,
                { status },
              ),
            );
          });
        },
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy(
          new DockerApiError(
            "docker_api_timeout",
            `Docker API ${method} request timed out`,
          ),
        );
      });
      req.on("error", (error) => {
        if (error instanceof DockerApiError) {
          reject(error);
          return;
        }
        reject(
          new DockerApiError(
            "docker_connection_error",
            "Could not communicate with the Docker daemon socket",
          ),
        );
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  return {
    socketPath,
    request,
    async inspectContainer(idOrName) {
      const { body } = await request(
        "GET",
        `/containers/${encodeURIComponent(idOrName)}/json`,
      );
      return body;
    },
    async listProjectContainers(projectName) {
      const filters = JSON.stringify({
        label: [`com.docker.compose.project=${projectName}`],
      });
      const { body } = await request(
        "GET",
        `/containers/json?all=1&filters=${encodeURIComponent(filters)}`,
      );
      return Array.isArray(body) ? body : [];
    },
    async inspectImage(imageRef) {
      try {
        const { body } = await request(
          "GET",
          `/images/${encodeURIComponent(imageRef)}/json`,
        );
        return body;
      } catch {
        return null;
      }
    },
    async pullImage(imageRef) {
      const existing = await this.inspectImage(imageRef);
      if (existing?.Id) return existing;
      const { body } = await request(
        "POST",
        `/images/create?fromImage=${encodeURIComponent(imageRef)}`,
        { timeoutMs: 10 * 60_000, raw: true },
      );
      assertPullStreamSucceeded(body);
      const pulled = await this.inspectImage(imageRef);
      if (!pulled?.Id) {
        throw new DockerApiError(
          "image_pull_failed",
          "Verified image was not found locally after pull",
        );
      }
      return pulled;
    },
    async createContainer(name, config) {
      const query = name ? `?name=${encodeURIComponent(name)}` : "";
      const { body } = await request("POST", `/containers/create${query}`, {
        body: config,
      });
      return body;
    },
    async startContainer(id) {
      await request("POST", `/containers/${encodeURIComponent(id)}/start`);
    },
    async stopContainer(id, timeoutSeconds = 120) {
      try {
        await request(
          "POST",
          `/containers/${encodeURIComponent(id)}/stop?t=${timeoutSeconds}`,
          { timeoutMs: (timeoutSeconds + 30) * 1000 },
        );
      } catch (error) {
        if (error?.status !== 304) throw error;
      }
    },
    async renameContainer(id, newName) {
      await request(
        "POST",
        `/containers/${encodeURIComponent(id)}/rename?name=${encodeURIComponent(newName)}`,
      );
    },
    async removeContainer(id, { force = false } = {}) {
      await request(
        "DELETE",
        `/containers/${encodeURIComponent(id)}?force=${force ? "1" : "0"}`,
      );
    },
    async execInContainer(id, cmd, { timeoutMs = 10 * 60_000 } = {}) {
      const { body: created } = await request(
        "POST",
        `/containers/${encodeURIComponent(id)}/exec`,
        {
          body: {
            AttachStdout: true,
            AttachStderr: true,
            Cmd: cmd,
          },
        },
      );
      const { body: output } = await request(
        "POST",
        `/exec/${encodeURIComponent(created.Id)}/start`,
        {
          body: { Detach: false, Tty: false },
          timeoutMs,
          raw: true,
        },
      );
      const { body: inspected } = await request(
        "GET",
        `/exec/${encodeURIComponent(created.Id)}/json`,
      );
      return {
        exitCode: inspected.ExitCode,
        output: decodeDockerStream(output),
      };
    },
    async waitContainerHealthy(id, { timeoutMs = 180_000 } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const info = await this.inspectContainer(id);
        const state = info?.State;
        if (!state?.Running && state?.Status !== "created") {
          throw new DockerApiError(
            "container_exited",
            `Replacement container exited before becoming healthy (exit ${state?.ExitCode ?? "unknown"})`,
          );
        }
        const health = state?.Health?.Status;
        if (health === "healthy") return info;
        if (!health && state?.Running) return info;
        await sleep(2_000);
      }
      throw new DockerApiError(
        "container_unhealthy",
        "Replacement container did not become healthy before timeout",
      );
    },
  };
}

function decodeDockerStream(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return buffer?.toString?.("utf8") ?? "";
  }
  let offset = 0;
  const parts = [];
  while (offset + 8 <= buffer.length) {
    const streamType = buffer[offset];
    const size = buffer.readUInt32BE(offset + 4);
    if (
      (streamType !== 1 && streamType !== 2 && streamType !== 3) ||
      offset + 8 + size > buffer.length
    ) {
      return buffer.toString("utf8");
    }
    parts.push(buffer.subarray(offset + 8, offset + 8 + size).toString("utf8"));
    offset += 8 + size;
  }
  return parts.join("");
}

/**
 * Copies the existing container configuration so volumes, networks, ports,
 * command arguments, memory limits, init, and operator environment variables
 * survive replacement.
 */
export function buildReplacementContainerSpec(inspected, targetImage) {
  const endpointsConfig = {};
  const networks = inspected.NetworkSettings?.Networks ?? {};
  const shortId = String(inspected.Id ?? "").slice(0, 12);
  for (const [networkName, networkConfig] of Object.entries(networks)) {
    endpointsConfig[networkName] = {
      Aliases: Array.isArray(networkConfig.Aliases)
        ? networkConfig.Aliases.filter((alias) => alias !== shortId)
        : undefined,
    };
  }
  const hostConfig = { ...inspected.HostConfig };
  const customHostname =
    inspected.Config.Hostname && inspected.Config.Hostname !== shortId
      ? inspected.Config.Hostname
      : undefined;
  const config = {
    ...(customHostname ? { Hostname: customHostname } : {}),
    User: inspected.Config.User,
    Env: inspected.Config.Env,
    ...(inspected.Config.Cmd ? { Cmd: inspected.Config.Cmd } : {}),
    ...(inspected.Config.Entrypoint
      ? { Entrypoint: inspected.Config.Entrypoint }
      : {}),
    ExposedPorts: inspected.Config.ExposedPorts,
    Image: targetImage,
    WorkingDir: inspected.Config.WorkingDir,
    Labels: {
      ...(inspected.Config.Labels ?? {}),
      "memex.updater.image": targetImage,
    },
    StopSignal: inspected.Config.StopSignal,
    StopTimeout: inspected.Config.StopTimeout,
    Healthcheck: inspected.Config.Healthcheck,
    HostConfig: hostConfig,
    NetworkingConfig: { EndpointsConfig: endpointsConfig },
  };
  return config;
}

export function containerMatchesImage(inspected, targetImage, inspectedImage) {
  if (!inspected) return false;
  if (inspected.Config?.Image === targetImage) return true;
  if (inspectedImage?.Id && inspected.Image === inspectedImage.Id) return true;
  const targetDigest = targetImage.includes("@sha256:")
    ? targetImage.split("@")[1]
    : null;
  if (targetDigest && Array.isArray(inspectedImage?.RepoDigests)) {
    if (
      inspectedImage.RepoDigests.some((digest) =>
        digest.endsWith(targetDigest),
      ) &&
      inspected.Image === inspectedImage.Id
    ) {
      return true;
    }
  }
  return false;
}
