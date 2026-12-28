import { getMeasuredServer } from "@app/common/features/product-analytics/types";
import {
  HOSTED_MEMEX_PUBLIC_ORIGIN,
  MEMEX_RUNTIME_CONFIG_GLOBAL,
} from "@app/common/features/self-hosting/types";
import { expect, onTestFinished, test } from "vitest";
import { createAppRuntimeConfig } from "./create-app-runtime-config";

test("a server cannot switch on the measuring of a development build", () => {
  Object.assign(globalThis, {
    [MEMEX_RUNTIME_CONFIG_GLOBAL]: {
      publicOrigin: HOSTED_MEMEX_PUBLIC_ORIGIN,
      posthogProjectKey: "phc_" + "a".repeat(40),
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, MEMEX_RUNTIME_CONFIG_GLOBAL);
  });
  const config = createAppRuntimeConfig();
  expect(config.publicOrigin).toBe(HOSTED_MEMEX_PUBLIC_ORIGIN);
  expect(config.posthogProjectKey).toBe("");
  expect(getMeasuredServer(config)).toBeNull();
});
