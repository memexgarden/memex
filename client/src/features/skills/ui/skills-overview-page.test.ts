import { expect, it } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { SkillsOverviewPageLogic } from "./skills-overview-page-logic";

it("reports a library that does not download and loads it on retry", async () => {
  const errors: unknown[] = [];
  let isOffline = true;
  const { logic } = await setupLogicTest(
    {},
    () =>
      new SkillsOverviewPageLogic({
        loadSkillLibrary: async () => {
          if (isOffline) throw new Error("offline");
          return import("../utils/library");
        },
        errorHandling: { captureError: (error) => void errors.push(error) },
      }),
  );
  expect(logic.state.loadState).toBe("error");
  expect(errors).toEqual([new Error("offline")]);

  isOffline = false;
  await logic.retry();

  expect(logic.state.loadState).toBe("success");
  expect(logic.state.filteredSkills.length).toBeGreaterThan(0);
  expect(errors).toHaveLength(1);
});
