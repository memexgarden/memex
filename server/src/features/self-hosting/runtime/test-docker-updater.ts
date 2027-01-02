import { generateKeyPairSync, sign } from "node:crypto";

export const DIGEST_A = "a".repeat(64);
export const DIGEST_B = "b".repeat(64);
export const DIGEST_PG = "c".repeat(64);
export const DIGEST_QD = "d".repeat(64);
export const DIGEST_UP_OLD = "e".repeat(64);
export const DIGEST_UP_NEW = "f".repeat(64);

export interface FakeContainer {
  Id: string;
  Name: string;
  Image: string;
  Config: {
    Hostname: string;
    Image: string;
    Cmd?: string[];
    Entrypoint?: string[];
    Env: string[];
    Labels: Record<string, string>;
  };
  HostConfig: Record<string, unknown>;
  Mounts?: Array<{ Source: string; Destination: string }>;
  NetworkSettings: {
    Networks: Record<string, unknown>;
  };
  State: {
    Running: boolean;
    Status: string;
    ExitCode?: number;
    Health?: { Status: string };
  };
}

interface CreateContainerSpec {
  Hostname?: string;
  Image: string;
  Cmd?: string[];
  Entrypoint?: string[];
  Env?: string[];
  Labels?: Record<string, string>;
  HostConfig?: Record<string, unknown>;
  NetworkingConfig?: {
    EndpointsConfig?: Record<string, unknown>;
  };
}

export function createTrustFixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  const signManifest = (
    payload: Record<string, unknown>,
    keyId = "test-key",
  ) => {
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    );
    const signature = sign(
      null,
      Buffer.from(encoded, "base64url"),
      privateKey,
    ).toString("base64url");
    return {
      algorithm: "Ed25519",
      keyId,
      payload: encoded,
      signature,
    };
  };
  return { publicKeyPem, signManifest };
}

export function makeRelease({
  version,
  schemaVersion = 1,
  requiresBackup = true,
  memexDigest = DIGEST_B,
  postgresDigest = DIGEST_PG,
  qdrantDigest = DIGEST_QD,
  updaterDigest = DIGEST_UP_OLD,
}: {
  version: string;
  schemaVersion?: number;
  requiresBackup?: boolean;
  memexDigest?: string;
  postgresDigest?: string;
  qdrantDigest?: string;
  updaterDigest?: string;
}) {
  return {
    version,
    runtime: "native",
    publishedAt: "2027-01-02T00:00:00.000Z",
    protocolVersion: 1,
    schemaVersion,
    minExtensionVersion: "1.0.0",
    maxExtensionVersion: null,
    recommendedExtensionVersion: "1.0.0",
    requiresBackup,
    releaseNotesUrl: "https://github.com/memexgarden/memex/releases",
    artifacts: [],
    docker: {
      images: {
        memex: `ghcr.io/memexgarden/memex@sha256:${memexDigest}`,
        postgres: `ghcr.io/memexgarden/memex-postgres@sha256:${postgresDigest}`,
        qdrant: `qdrant/qdrant@sha256:${qdrantDigest}`,
        updater: `ghcr.io/memexgarden/memex-updater@sha256:${updaterDigest}`,
      },
    },
  };
}

export function createFakeDocker({
  backupExitCode = 0,
  failStartForImage = null,
  failPullForImage = null,
  updaterHostSocket = "/var/run/docker.sock",
  updaterSecurityOpt,
}: {
  backupExitCode?: number;
  failStartForImage?: string | null;
  failPullForImage?: string | null;
  updaterHostSocket?: string;
  updaterSecurityOpt?: string[];
} = {}) {
  const containers = new Map<string, FakeContainer>();
  const createdSpecs: Array<{ name: string; spec: CreateContainerSpec }> = [];
  const actions: string[] = [];
  let seq = 1;

  const seed = (service: string, image: string) => {
    const id = `${service}-id-${seq++}`;
    containers.set(id, {
      Id: id,
      Name: `/memex-${service}-1`,
      Image: `img-${image}`,
      Config: {
        Hostname: id.slice(0, 12),
        Image: image,
        ...(service === "qdrant"
          ? {
              Cmd: [
                "./entrypoint.sh",
                "--config-path",
                "/run/memex-secrets/qdrant-config.yaml",
              ],
            }
          : {}),
        Env: ["MEMEX_PUBLIC_ORIGIN=https://memex.example.com"],
        Labels: {
          "com.docker.compose.project": "memex",
          "com.docker.compose.service": service,
        },
      },
      HostConfig: {
        Binds:
          service === "updater"
            ? [`${updaterHostSocket}:/var/run/docker.sock`]
            : [],
        ...(service === "updater" && updaterSecurityOpt
          ? { SecurityOpt: updaterSecurityOpt }
          : {}),
      },
      Mounts:
        service === "updater"
          ? [{ Source: updaterHostSocket, Destination: "/var/run/docker.sock" }]
          : [],
      NetworkSettings: {
        Networks: { "memex-internal": { Aliases: [service] } },
      },
      State: {
        Running: true,
        Status: "running",
        Health: { Status: "healthy" },
      },
    });
    return id;
  };

  seed("postgres", `ghcr.io/memexgarden/memex-postgres@sha256:${DIGEST_PG}`);
  seed("qdrant", `qdrant/qdrant@sha256:${DIGEST_QD}`);
  seed("memex", `ghcr.io/memexgarden/memex@sha256:${DIGEST_A}`);
  const updaterId = seed(
    "updater",
    `ghcr.io/memexgarden/memex-updater@sha256:${DIGEST_UP_OLD}`,
  );

  return {
    socketPath: "/var/run/docker.sock",
    actions,
    createdSpecs,
    updaterId,
    containers,
    async listProjectContainers() {
      return [...containers.values()].map((entry) => ({
        Id: entry.Id,
        Names: [entry.Name],
        Labels: entry.Config.Labels,
      }));
    },
    async inspectContainer(id: string) {
      const entry = containers.get(id);
      if (!entry) throw new Error(`Unknown container ${id}`);
      return entry;
    },
    async inspectImage(imageRef: string) {
      return { Id: `img-${imageRef}`, RepoDigests: [imageRef] };
    },
    async pullImage(imageRef: string) {
      actions.push(`pull:${imageRef}`);
      if (failPullForImage && imageRef === failPullForImage) {
        return null;
      }
      return { Id: `img-${imageRef}`, RepoDigests: [imageRef] };
    },
    async createContainer(name: string, spec: CreateContainerSpec) {
      const id = `new-${name}-${seq++}`;
      actions.push(`create:${name}:${spec.Image}`);
      createdSpecs.push({ name, spec });
      containers.set(id, {
        Id: id,
        Name: `/${name}`,
        Image: `img-${spec.Image}`,
        Config: {
          Hostname: spec.Hostname ?? id.slice(0, 12),
          Image: spec.Image,
          ...(spec.Cmd ? { Cmd: spec.Cmd } : {}),
          ...(spec.Entrypoint ? { Entrypoint: spec.Entrypoint } : {}),
          Env: spec.Env ?? [],
          Labels: spec.Labels ?? {},
        },
        HostConfig: spec.HostConfig ?? {},
        NetworkSettings: {
          Networks: spec.NetworkingConfig?.EndpointsConfig ?? {},
        },
        State: {
          Running: false,
          Status: "created",
          Health: { Status: "starting" },
        },
      });
      return { Id: id };
    },
    async startContainer(id: string) {
      const entry = containers.get(id);
      if (!entry) throw new Error(`Unknown container ${id}`);
      actions.push(`start:${entry.Name.slice(1)}:${entry.Config.Image}`);
      if (failStartForImage && entry.Config.Image === failStartForImage) {
        entry.State = { Running: false, Status: "exited", ExitCode: 1 };
        return;
      }
      entry.State = {
        Running: true,
        Status: "running",
        Health: { Status: "healthy" },
      };
    },
    async stopContainer(id: string) {
      const entry = containers.get(id);
      if (!entry) return;
      actions.push(`stop:${entry.Name.slice(1)}`);
      entry.State.Running = false;
    },
    async renameContainer(id: string, newName: string) {
      const entry = containers.get(id);
      if (!entry) throw new Error(`Unknown container ${id}`);
      entry.Name = `/${newName}`;
    },
    async removeContainer(id: string) {
      const entry = containers.get(id);
      if (entry) actions.push(`remove:${entry.Name.slice(1)}`);
      containers.delete(id);
    },
    async execInContainer(_id: string, cmd: string[]) {
      if (cmd.includes("backup")) {
        actions.push("exec:backup");
        return {
          exitCode: backupExitCode,
          output: backupExitCode === 0 ? "ok" : "disk full",
        };
      }
      return {
        exitCode: 0,
        output: JSON.stringify({
          backupId: "2027-01-02_12-00-00-000Z",
          completedAt: "2027-01-02T12:00:00.000Z",
        }),
      };
    },
    async waitContainerHealthy(id: string) {
      const entry = containers.get(id);
      if (!entry?.State.Running) {
        throw new Error(`Container ${id} failed health check`);
      }
      return entry;
    },
  };
}
