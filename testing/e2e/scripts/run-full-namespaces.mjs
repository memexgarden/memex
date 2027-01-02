import { takeTestServer } from "../../../scripts/dev/machine-lock.mjs";
import { takeExtensionNamespace } from "../extension/namespace.ts";

// The test backends of `run-full.mjs` and their port offsets.
//
// keys: what a newly created namespace gets in provider-keys.env (copied from
// the repo's env files, never printed). Existing files are left alone.
export const namespaces = {
  harness: { offset: 1000, keys: ["stripe"] },
  library: { offset: 1100, keys: ["stripe"] },
  backend: { offset: 1300, keys: ["stripe"] },
  content: { offset: 1400, keys: ["stripe"] },
  ai: { offset: 1500, keys: ["stripe"] },
  search: { offset: 1600, keys: ["stripe"] },
  idle: { offset: 1800, keys: ["stripe"], idleSleep: true },
  // Its offset comes from extension/namespace.ts.
  extension: { keys: ["stripe"] },
  // The Stripe-free account deletion test needs a stack without any key.
  nostripe: { offset: 3600, keys: [] },
  mobile: { offset: 1200, keys: ["stripe"], mobile: true },
  mobile2: { offset: 4300, keys: ["stripe"], mobile: true },
};

export const mainNamespaces = Object.keys(namespaces).filter(
  (name) => !namespaces[name].mobile,
);

// For each key: the file, the name there, and the name in provider-keys.env.
export const keySources = {
  stripe: ["server/.env.local", "STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY"],
};

/** Every part runs, also when the shell that starts the run names some. */
export const extensionEnv = () => ({
  E2E_EXTENSION_NAMESPACE: "extension",
  E2E_EXTENSION_PORT_OFFSET: String(namespaces.extension.offset),
  E2E_EXTENSION_KEEP_BACKEND: "1",
  E2E_EXTENSION_PARTS: undefined,
  E2E_EXTENSION_FRESH_SHARDS: "1",
});

/**
 * Takes the namespaces of a full run and their ports until it ends, and gives
 * their names. It waits while another run has one of them.
 */
export async function takeNamespaces(withMobile, nsHome) {
  const names = withMobile ? Object.keys(namespaces) : mainNamespaces;
  // `test:e2e:extension` uses the same extension namespace.
  process.env.E2E_EXTENSION_NAMESPACE = "extension";
  const { portOffset } = await takeExtensionNamespace();
  // Also with an unused one: two runs that take the same two ports in another
  // order would wait for each other.
  const other = Object.keys(namespaces).find(
    (name) => namespaces[name].offset === portOffset,
  );
  if (other) {
    throw new Error(
      `The full run uses port offset ${portOffset} for "${other}", so the extension namespace cannot have it. Unset E2E_EXTENSION_PORT_OFFSET. If the namespace "extension" already has this offset, destroy it.`,
    );
  }
  namespaces.extension.offset = portOffset;
  for (const name of names.filter((name) => name !== "extension")) {
    await takeTestServer(nsHome(name), () => [namespaces[name].offset]);
  }
  return names;
}
