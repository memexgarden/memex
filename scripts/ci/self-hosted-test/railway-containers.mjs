// The parts of Railway that the replacement test needs, on the Docker of the
// runner: a private network, volumes, a bucket, the public address with TLS
// and the services of the real plan. No credential and no request to Railway.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PUBLIC_HOST = "memex-railway.test";
const PUBLIC_TLS_PORT = 8443;
const PUBLIC_PLAIN_PORT = 8090;
// Railpack also takes the newest Node 24.
const IMAGE = "node:24";
const NETWORK = "memex-railway";
const BUCKET_HOST = "bucket.railway.internal";
const BUCKET_PORT = 7070;
const LONGEST_START_MS = 120_000;
const MOST_RESTARTS = 8;
/** The ports of the services without a variable for it. */
const PORTS = { db: 5432, "memex-gateway": 8000, "memex-caddy": 8080 };

const docker = (args, options = {}) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  })?.trim();
const quietly = (args) => {
  try {
    return docker(args, { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};
const container = (service) => `memex-railway-${service}`;

// The package has the compiled runtime, and the last one only checks sources.
const NOT_NEEDED = ["build-self-hosted-runtime.mjs", "pnpm run railway:build:"];

/** Runs the build commands of the plan. */
export function buildApp({ app, bundle, plan }) {
  execFileSync("tar", [
    "-xzf",
    bundle,
    "-C",
    app,
    "--strip-components=1",
    "bundle/dist/server/self-hosted",
    "bundle/server/database/migrations/migration-order.json",
  ]);
  const { packageManager } = JSON.parse(
    readFileSync(path.join(app, "package.json"), "utf8"),
  );
  const commands = new Set(
    plan.services
      .flatMap(({ build }) => build.buildCommand.split(" && "))
      .filter((command) => !NOT_NEEDED.some((part) => command.includes(part))),
  );
  docker(
    [
      "run",
      "--rm",
      "-v",
      `${app}:/app`,
      "-w",
      "/app",
      "-e",
      "CI=true",
      IMAGE,
      "sh",
      "-euxc",
      [
        `npm install --global ${packageManager.split("+")[0]}`,
        ...commands,
      ].join("\n"),
    ],
    { stdio: "inherit" },
  );
}

/** Writes the settings with the command of the installation guide. */
export function configure({ app, state, release, adminEmail }) {
  mkdirSync(state, { recursive: true });
  const envFile = path.join(state, ".env");
  execFileSync(
    process.execPath,
    [
      path.join(app, "client/touchpoints/self-hosting/setup/configure.mjs"),
      "--env-path",
      envFile,
      "--home",
      path.join(state, "memex-home"),
      "--install-root",
      state,
      "--url",
      `https://${PUBLIC_HOST}`,
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        // Older than each release, so that the replacement changes the version.
        MEMEX_SERVER_VERSION: "0.0.1",
        MEMEX_MIN_EXTENSION_VERSION: release.minExtensionVersion,
        MEMEX_MAX_EXTENSION_VERSION: release.maxExtensionVersion,
        MEMEX_RECOMMENDED_EXTENSION_VERSION:
          release.recommendedExtensionVersion,
      },
    },
  );
  const settings = readFileSync(envFile, "utf8").replace(
    /^MEMEX_ADMIN_EMAILS=.*$/m,
    `MEMEX_ADMIN_EMAILS=${adminEmail}`,
  );
  // A project token has the form of a UUID. This one opens nothing.
  writeFileSync(
    envFile,
    `${settings}\nMEMEX_RAILWAY_PROJECT_TOKEN=${randomUUID()}\n`,
    { mode: 0o600 },
  );
}

/** The services of railway.ts, with the values that Railway fills in. */
export async function loadPlan({ app, state }) {
  const folder = path.join(app, "client/touchpoints/self-hosting/railway");
  if (!existsSync(path.join(folder, "node_modules"))) {
    // The same command as in deploy.sh.
    execFileSync(
      "pnpm",
      [
        "install",
        "--frozen-lockfile",
        "--prod",
        "--ignore-workspace",
        "--ignore-scripts",
      ],
      { cwd: folder, stdio: "inherit" },
    );
  }
  process.env.MEMEX_RAILWAY_BUNDLE_DIR = state;
  const { buildRailwayProject } = await import(
    pathToFileURL(path.join(folder, "railway.ts")).href
  );
  const { resources } = buildRailwayProject();
  const bucket = bucketAccess(state);
  const valueOf = (variable) => {
    if (variable.type === "reference") return bucket[variable.output];
    return variable.value?.value ?? variable.value;
  };
  return {
    services: resources
      .filter(({ type }) => type === "service")
      .map(({ name, build, deploy, variables, volumeAttachments = {} }) => ({
        name,
        build,
        deploy,
        variables: Object.fromEntries(
          Object.entries(variables).map(([key, value]) => [
            key,
            String(valueOf(value)),
          ]),
        ),
        volumes: Object.entries(volumeAttachments).map(
          ([volume, { mountPath }]) => `memex-railway-${volume}:${mountPath}`,
        ),
      })),
  };
}

function bucketAccess(state) {
  const file = path.join(state, "bucket.json");
  if (!existsSync(file)) {
    const access = {
      ENDPOINT: `http://${BUCKET_HOST}:${BUCKET_PORT}`,
      REGION: "auto",
      BUCKET: "memex-storage",
      ACCESS_KEY_ID: randomUUID(),
      SECRET_ACCESS_KEY: randomUUID(),
    };
    writeFileSync(file, JSON.stringify(access), { mode: 0o600 });
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

const program = (app, name) => {
  const [file] = globSync(`.memex-programs/${name}/**/${name}`, { cwd: app });
  if (!file) throw new Error(`The build installed no ${name}`);
  return `/app/${file}`;
};

/** The bucket and the public address, which no deployment replaces. */
export function startPlatform({ app, state }) {
  docker(["network", "create", "--ipv6", NETWORK]);
  const bucket = bucketAccess(state);
  docker(
    [
      "run",
      "-d",
      "--name",
      container("bucket"),
      "--network",
      NETWORK,
      "--network-alias",
      BUCKET_HOST,
      "--network-alias",
      `${bucket.BUCKET}.${BUCKET_HOST}`,
      "-v",
      `${app}:/app:ro`,
      "-v",
      "memex-railway-bucket:/data",
      "-e",
      "ROOT_ACCESS_KEY",
      "-e",
      "ROOT_SECRET_KEY",
      IMAGE,
      "sh",
      "-ec",
      `mkdir -p /data/${bucket.BUCKET}; exec ${program(app, "versitygw")} --region ${bucket.REGION} --port :${BUCKET_PORT} --virtual-domain ${BUCKET_HOST}:${BUCKET_PORT} posix /data`,
    ],
    {
      env: {
        ...process.env,
        ROOT_ACCESS_KEY: bucket.ACCESS_KEY_ID,
        ROOT_SECRET_KEY: bucket.SECRET_ACCESS_KEY,
      },
    },
  );

  const edge = path.join(state, "edge");
  mkdirSync(edge, { recursive: true });
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=${PUBLIC_HOST}`,
      "-addext",
      `subjectAltName=DNS:${PUBLIC_HOST}`,
      "-keyout",
      path.join(edge, "key.pem"),
      "-out",
      path.join(edge, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const upstream = "reverse_proxy memex-caddy.railway.internal:8080";
  writeFileSync(
    path.join(edge, "Caddyfile"),
    `{
	admin off
	auto_https disable_redirects
}
https://${PUBLIC_HOST} {
	tls /edge/cert.pem /edge/key.pem
	${upstream}
}
# For the reads of the test itself, which cannot use a private name.
http:// {
	${upstream} {
		header_up Host ${PUBLIC_HOST}
		header_up X-Forwarded-Proto https
	}
}
`,
  );
  docker([
    "run",
    "-d",
    "--name",
    container("edge"),
    "--network",
    NETWORK,
    "--network-alias",
    PUBLIC_HOST,
    "-p",
    `127.0.0.1:${PUBLIC_TLS_PORT}:443`,
    "-p",
    `127.0.0.1:${PUBLIC_PLAIN_PORT}:80`,
    "-v",
    `${app}:/app:ro`,
    "-v",
    `${edge}:/edge:ro`,
    IMAGE,
    program(app, "caddy"),
    "run",
    "--config",
    "/edge/Caddyfile",
  ]);
  const { publicKey } = new X509Certificate(
    readFileSync(path.join(edge, "cert.pem")),
  );
  const pin = createHash("sha256")
    .update(publicKey.export({ format: "der", type: "spki" }))
    .digest("base64");
  // For E2E_SELF_HOSTED_BROWSER, see testing/e2e/self-hosted/installed-server.ts.
  writeFileSync(
    path.join(state, "browser.json"),
    JSON.stringify({
      hostRules: [`MAP ${PUBLIC_HOST} 127.0.0.1:${PUBLIC_TLS_PORT}`],
      certificatePins: [pin],
    }),
  );
}

/** Replaces a service: its container and all files outside a volume go away. */
export function deployContainer({ app, service }) {
  const { name, deploy, variables, volumes } = service;
  quietly([
    "stop",
    "--time",
    String(deploy.drainingSeconds ?? 10),
    container(name),
  ]);
  quietly(["rm", "--force", container(name)]);
  const restart =
    deploy.restartPolicyType === "NEVER"
      ? "no"
      : `on-failure:${deploy.restartPolicyMaxRetries}`;
  // The values go through the environment, so no secret is in a process list.
  return docker(
    [
      "run",
      "-d",
      "--name",
      container(name),
      "--restart",
      restart,
      "--network",
      NETWORK,
      "--network-alias",
      `${name}.railway.internal`,
      "-v",
      `${app}:/app:ro`,
      "-w",
      "/app",
      ...volumes.flatMap((volume) => ["-v", volume]),
      ...Object.keys(variables).flatMap((key) => ["-e", key]),
      // Bash replaces itself with the command, which so gets the stop signal.
      IMAGE,
      "bash",
      "-c",
      deploy.startCommand,
    ],
    { env: { ...process.env, ...variables } },
  );
}

/** The state of the deployment, in the words of Railway. */
export function deploymentStatus({ name, deploy, variables }) {
  const [state, exitCode, restarts] = docker([
    "inspect",
    "--format",
    "{{.State.Status}} {{.State.ExitCode}} {{.RestartCount}}",
    container(name),
  ]).split(" ");
  if (state === "exited") {
    return exitCode === "0" && deploy.restartPolicyType === "NEVER"
      ? "COMPLETED"
      : "CRASHED";
  }
  if (Number(restarts) >= MOST_RESTARTS) return "CRASHED";
  if (state !== "running" || deploy.restartPolicyType === "NEVER") {
    return "DEPLOYING";
  }
  const port =
    variables.PORT ??
    variables.PGRST_SERVER_PORT ??
    variables.MEMEX_OBJECT_STORAGE_PORT ??
    PORTS[name];
  // Railway checks no more than the process without a path. This also wants a
  // listener, so that a service in a restart loop does not count as ready.
  const check = deploy.healthcheckPath
    ? `fetch("http://127.0.0.1:${port}${deploy.healthcheckPath}").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`
    : `require("node:net").connect(${port}, "127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(1))`;
  return quietly(["exec", container(name), "node", "-e", check]) === null
    ? "DEPLOYING"
    : "SUCCESS";
}

export function waitForDeployment(service) {
  const deadline = Date.now() + LONGEST_START_MS;
  for (;;) {
    const status = deploymentStatus(service);
    if (status === "SUCCESS" || status === "COMPLETED") return;
    if (status === "CRASHED" || Date.now() > deadline) {
      throw new Error(`${service.name} ended in ${status}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}

export function bucketFiles() {
  return docker([
    "exec",
    container("bucket"),
    "find",
    "/data",
    "-type",
    "f",
    "-not",
    "-path",
    "*/.*",
  ])
    .split("\n")
    .filter(Boolean)
    .sort();
}

export function printLogs() {
  const names = docker([
    "ps",
    "-a",
    "--filter",
    `network=${NETWORK}`,
    "--format",
    "{{.Names}} {{.Status}}",
  ]).split("\n");
  for (const line of names) {
    process.stdout.write(`== ${line}\n`);
    execFileSync("docker", ["logs", "--tail", "60", line.split(" ")[0]], {
      stdio: ["ignore", "inherit", "inherit"],
    });
  }
}
