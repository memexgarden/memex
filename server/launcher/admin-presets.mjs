import { isDeepStrictEqual } from "node:util";
import profiles from "./performance-profiles.json" with { type: "json" };
import { validatePerformanceValues } from "./performance-values.mjs";

function presetValues(id) {
  if (!profiles.presets.some((preset) => preset.id === id)) {
    throw new Error("Unknown Memex performance preset");
  }
  return Object.fromEntries(
    profiles.settings.map((setting) => [setting.id, setting.values[id]]),
  );
}

export function presetForRequest(request) {
  if (request?.operation === "performance") {
    for (const { id } of profiles.presets) {
      if (isDeepStrictEqual(request.values, presetValues(id))) return id;
    }
  }
  throw new Error(
    "Select a built-in performance preset on this systemd installation",
  );
}

export function presetEnvironment(id) {
  return validatePerformanceValues(presetValues(id), profiles).envVars;
}
