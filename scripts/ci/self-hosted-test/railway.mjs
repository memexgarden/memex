/* oxlint-disable no-console -- The command reports its steps in the terminal. */
// The Railway part of the self-hosted release test: does the note survive when
// each service is replaced? The plan, the build and start commands and the
// updater are the real ones. Docker and a local API stand in for Railway. Both
// sides run the code of this commit: linux.sh tests the update from the base.
//
//   node railway.mjs up --app <checkout> --package <dir> --state <dir>
//   node railway.mjs replace --app <checkout> --package <dir> --state <dir>
//   node railway.mjs logs
//
// <checkout> has its packages installed, and <dir> of --package comes from
// package.mjs. `up` leaves the browser settings in <state>/browser.json.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  bucketFiles,
  buildApp,
  configure,
  deployContainer,
  deploymentStatus,
  loadPlan,
  printLogs,
  startPlatform,
  waitForDeployment,
} from "./railway-containers.mjs";

const log = (line) => console.log(`[railway-test] ${line}`);

async function up({ app, bundle, state, release }) {
  configure({
    app,
    state,
    release,
    adminEmail: process.env.E2E_SELF_HOSTED_ADMIN_EMAIL,
  });
  const plan = await loadPlan({ app, state });
  buildApp({ app, bundle, plan });
  startPlatform({ app, state });
  // The migration has no second try, so the database must answer first.
  const isFirst = ({ name }) => name === "db";
  const isSecond = ({ name }) => name === "migrate";
  const groups = [
    plan.services.filter(isFirst),
    plan.services.filter(isSecond),
    plan.services.filter((service) => !isFirst(service) && !isSecond(service)),
  ];
  for (const group of groups) {
    for (const service of group) deployContainer({ app, service });
    for (const service of group) {
      waitForDeployment(service);
      log(`${service.name} is ready`);
    }
  }
}

/** The part of Railway's API that railway-adapter.mjs uses. */
async function startApi({ app, plan }) {
  const byName = new Map(
    plan.services.map((service) => [service.name, service]),
  );
  const deployments = new Map(
    plan.services.map(({ name }) => [name, "before"]),
  );
  const operations = {
    MemexRailwayProjectToken: () => ({
      projectToken: { projectId: "project", environmentId: "environment" },
    }),
    MemexRailwayServices: () => ({
      project: {
        services: {
          edges: [...byName.keys()].map((name) => ({
            node: { id: name, name },
          })),
        },
      },
    }),
    MemexRailwayVariables: ({ serviceId }) => ({
      variables: byName.get(serviceId).variables,
    }),
    MemexRailwayVariableCollectionUpsert: ({ input }) => {
      Object.assign(byName.get(input.serviceId).variables, input.variables);
      return { variableCollectionUpsert: true };
    },
    MemexRailwayServiceInstance: ({ serviceId }) => ({
      serviceInstance: {
        latestDeployment: {
          id: deployments.get(serviceId),
          status: deploymentStatus(byName.get(serviceId)),
        },
      },
    }),
    MemexRailwayServiceDeploy: ({ serviceId }) => {
      const id = deployContainer({ app, service: byName.get(serviceId) });
      deployments.set(serviceId, id);
      return { serviceInstanceDeployV2: id };
    },
  };
  const api = createServer(async (request, response) => {
    const { query, variables } = JSON.parse(await text(request));
    const [, name] = /(?:query|mutation) (\w+)/.exec(query);
    if (!operations[name]) return response.writeHead(400).end();
    response.end(JSON.stringify({ data: operations[name](variables) }));
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  return {
    url: `http://127.0.0.1:${api.address().port}`,
    replaced: () =>
      [...deployments]
        .filter(([, id]) => id !== "before")
        .map(([name]) => name),
    close: () => {
      api.close();
      api.closeAllConnections();
    },
  };
}

/**
 * A clock that runs ten times as fast. The updater first waits 15 seconds per
 * service for a deployment that Railway starts itself, and none comes here.
 */
function fastClock({ Clock, Duration, Effect }) {
  const start = Date.now();
  const millis = () => start + (Date.now() - start) * 10;
  const nanos = () => BigInt(millis()) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.promise(
        () =>
          new Promise((resolve) => {
            setTimeout(resolve, Duration.toMillis(duration) / 10);
          }),
      ),
  };
}

async function replace({ app, state, release }) {
  const plan = await loadPlan({ app, state });
  const files = bucketFiles();
  if (!files.some((file) => file.includes("/content-bodies/"))) {
    throw new Error("The saved page is not in the bucket");
  }
  // The updater does not replace the database. A new deployment of the project does.
  const db = plan.services.find(({ name }) => name === "db");
  deployContainer({ app, service: db });
  waitForDeployment(db);
  log("db is replaced");

  const api = await startApi({ app, plan });
  const { MEMEX_RAILWAY_PROJECT_TOKEN } = plan.services.find(
    ({ name }) => name === "memex-core",
  ).variables;
  Object.assign(process.env, {
    MEMEX_RAILWAY_API_URL: api.url,
    MEMEX_RAILWAY_PROJECT_TOKEN,
    MEMEX_MANAGED_DEPLOYMENT: "true",
  });
  const ops = path.join(app, "client/touchpoints/self-hosting/ops");
  const [effect, { applyRailwayRelease }] = await Promise.all([
    import("effect"),
    import(pathToFileURL(path.join(ops, "railway-adapter.mjs")).href),
  ]);
  const { Clock, Effect } = effect;
  try {
    await Effect.runPromise(
      applyRailwayRelease({ release, log }).pipe(
        Effect.provideService(Clock.Clock, fastClock(effect)),
      ),
    );
  } finally {
    api.close();
  }
  const kept = plan.services
    .map(({ name }) => name)
    .filter((name) => name !== "db" && !api.replaced().includes(name));
  if (kept.length > 0) throw new Error(`Not replaced: ${kept.join(", ")}`);
  const present = new Set(bucketFiles());
  const lost = files.filter((file) => !present.has(file));
  if (lost.length > 0) throw new Error(`The bucket lost ${lost.length} files`);
  log(`Replaced each service with ${release.version}`);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    app: { type: "string" },
    package: { type: "string" },
    state: { type: "string" },
  },
});
const [command] = positionals;
if (command === "logs") {
  printLogs();
} else {
  const steps = { up, replace };
  if (!steps[command] || !values.app || !values.package || !values.state) {
    throw new Error("Usage: railway.mjs up|replace --app --package --state");
  }
  const packageDir = path.resolve(values.package);
  await steps[command]({
    app: path.resolve(values.app),
    bundle: path.join(packageDir, "bundle.tar.gz"),
    state: path.resolve(values.state),
    release: JSON.parse(
      readFileSync(path.join(packageDir, "release.json"), "utf8"),
    ),
  });
}
