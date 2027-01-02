import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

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
              new Error(
                `Docker API ${method} ${route} failed (${status}): ${buffer.toString("utf8").slice(0, 500)}`,
              ),
            );
          });
        },
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Docker API ${method} ${route} timed out`));
      });
      req.on("error", reject);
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
      // Skip network pull when the exact pinned digest is already cached locally.
      const existing = await this.inspectImage(imageRef);
      if (existing?.Id) return existing;
      await request(
        "POST",
        `/images/create?fromImage=${encodeURIComponent(imageRef)}`,
        { timeoutMs: 10 * 60_000, raw: true },
      );
      return this.inspectImage(imageRef);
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
        if (!String(error?.message).includes("(304)")) throw error;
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
          throw new Error(
            `Container ${info?.Name ?? id} exited with status ${state?.ExitCode}`,
          );
        }
        const health = state?.Health?.Status;
        if (health === "healthy") return info;
        if (!health && state?.Running) return info;
        await sleep(2_000);
      }
      throw new Error(`Container ${id} did not become healthy before timeout`);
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
 * memory limits, init, and operator environment variables survive replacement.
 */
export function buildReplacementContainerSpec(inspected, targetImage) {
  const endpointsConfig = {};
  const networks = inspected.NetworkSettings?.Networks ?? {};
  for (const [networkName, networkConfig] of Object.entries(networks)) {
    endpointsConfig[networkName] = {
      Aliases: Array.isArray(networkConfig.Aliases)
        ? networkConfig.Aliases.filter(
            (alias) => alias !== inspected.Id.slice(0, 12),
          )
        : undefined,
    };
  }
  const hostConfig = { ...inspected.HostConfig };
  // Docker rejects creating a container with both Binds and redundant empty fields cleanly.
  const config = {
    Hostname: inspected.Config.Hostname,
    User: inspected.Config.User,
    Env: inspected.Config.Env,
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
