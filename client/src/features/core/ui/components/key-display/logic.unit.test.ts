// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { KeyDisplayLogic } from "./logic";

function setupTest(keys: string[]) {
  const logger = new MemoryLoggerService();
  const logic = new KeyDisplayLogic({
    bgModules: null,
    logger,
    initialInputs: { keys },
  });
  return { logic, logger };
}

describe("KeyDisplayLogic", () => {
  it("formats the shortcut for the current platform", async () => {
    const { logic } = setupTest(["Accel", "ArrowDown"]);
    try {
      await logic.initialize();
      const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
      expect(logic.state.formattedKeys).toEqual([mac ? "⌘" : "Ctrl", "↓"]);
    } finally {
      await logic.cleanup();
    }
  });

  it("shows the raw shortcut and logs an unsupported numeric key code", async () => {
    const event = new KeyboardEvent("keydown", { code: "ArrowDown" });
    const keys = ["ControlLeft", event.keyCode];
    // @ts-expect-error Legacy keyCode is numeric, unlike KeyboardEvent.code.
    const { logic, logger } = setupTest(keys);
    try {
      await logic.initialize();
      expect(logic.state.formattedKeys).toEqual(keys);
      expect(logic.state.formatKeysState).toBe("error");
      expect(logger.entries).toContainEqual({
        level: "error",
        message: "key-display:format-keys",
        fields: { error: expect.any(TypeError) },
      });
    } finally {
      await logic.cleanup();
    }
  });
});
