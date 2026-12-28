// The option parser of chrome-web-store.mjs at commit 4ef7b6a2, where only the
// line breaks differ. A manual release of a commit up to that one runs it.
function readFlagValue(args, index, flagName) {
  const value = args[index + 1];
  if (value == null || value.startsWith("--")) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  const parsed = {
    publish: env.CHROME_WEB_STORE_PUBLISH === "true",
    checkAccess: false,
    skipBuild: false,
    zipPath: null,
    deployPercentage: env.CHROME_WEB_STORE_DEPLOY_PERCENTAGE ?? null,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
      continue;
    }

    if (arg === "--publish") {
      parsed.publish = true;
      continue;
    }

    if (arg === "--no-publish") {
      parsed.publish = false;
      continue;
    }

    if (arg === "--check-access") {
      parsed.checkAccess = true;
      continue;
    }

    if (arg === "--skip-build") {
      parsed.skipBuild = true;
      continue;
    }

    if (arg === "--zip") {
      parsed.zipPath = readFlagValue(argv, index, "--zip");
      index += 1;
      continue;
    }

    if (arg === "--deploy-percentage") {
      parsed.deployPercentage = readFlagValue(
        argv,
        index,
        "--deploy-percentage",
      );
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
}
