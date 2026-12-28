/* oxlint-disable no-console -- The help text goes to stdout. */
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
    replaceReview: env.CHROME_WEB_STORE_REPLACE_REVIEW === "true",
    waitForReview: false,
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

    if (arg === "--wait-for-review") {
      parsed.waitForReview = true;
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
      parsed.deployPercentage = readFlagValue(argv, index, "--deploy-percentage");
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
}

export function printHelp() {
  console.log(`Usage:
  node scripts/deploy/release/chrome-web-store.mjs [options]
  pnpm run deploy:ext:chrome -- --publish

Required environment variables:
  CHROME_WEB_STORE_EXTENSION_ID
  CHROME_WEB_STORE_CLIENT_ID
  CHROME_WEB_STORE_CLIENT_SECRET
  CHROME_WEB_STORE_REFRESH_TOKEN

Optional environment variables:
  CHROME_WEB_STORE_PUBLISHER_ID   Uses Chrome Web Store API v2 when set.
  CHROME_WEB_STORE_API_VERSION    v1 or v2. Defaults to v2 when publisher ID is set, otherwise v1.
  CHROME_WEB_STORE_REPLACE_REVIEW true cancels a review in progress when publishing. Chrome allows six a day. API v2 only.

Options:
  --publish                    Submit the uploaded package for review.
  --no-publish                 Upload only. Default unless CHROME_WEB_STORE_PUBLISH=true.
  --check-access               Sign in and read the item's status, then stop without uploading.
  --wait-for-review            Wait up to five hours for the review in progress, then stop without uploading. API v2 only.
  --skip-build                 Upload an existing zip instead of running pnpm run package:ext.
  --zip <path>                 Path to the packaged extension zip (defaults to dist/release/extension/extension-production.zip).
  --deploy-percentage <1-100>  Optional staged rollout percentage after publish.
`);
}
