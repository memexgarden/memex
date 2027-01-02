import { expect, it } from "vitest";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { SettingsLogic } from "./logic";

runOnTestServer();

/** Starts a profile edit and stops while the public profile loads. */
async function openProfileEdit() {
  const app = await setupSharedReadApp();
  const { bgModules, globalLogic } = app;
  const failures: unknown[] = [];
  bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") failures.push(event.options?.context);
  });
  const { logic } = await setupLogicTest(
    {},
    () =>
      new SettingsLogic({
        services: app.uiServices,
        bgModules,
        globalLogic,
        storage: {} as never,
        initialInputs: {
          events: globalLogic.events,
          uiCapabilities: createAppUICapabilities(),
          userProfileImageService: {
            convertImage: async ({ file }) => file,
            readFileAsBase64: async () => "",
          },
        },
      }),
  );
  failures.length = 0;
  const profile = app.holdNext("user_public_profiles");
  const edit = logic.beginUserProfileEdit(app.firstUser);
  await profile.reached;
  return { ...app, logic, failures, profile, edit };
}

it("shows the public profile that loads", async () => {
  const page = await openProfileEdit();
  page.profile.release();
  await page.edit;
  expect(page.logic.state.profileEditLoadState).toBe("success");
  expect(page.logic.state.editDisplayName).toBe(page.firstUser.email);
}, 30000);

it("does not report the late profile load of a page that opened again", async () => {
  const page = await openProfileEdit();
  await page.logic.cleanup();
  await page.logic.initialize();
  page.failures.length = 0;
  page.profile.fail(new Error("offline"));
  await page.edit;
  expect(page.failures).toEqual([]);
  expect(page.logic.state.profileEditLoadState).not.toBe("error");
}, 30000);

it("does not show the late profile of an account to the next account", async () => {
  const page = await openProfileEdit();
  const shown = page.logic.state.editDisplayName;
  await page.switchTo(page.second);
  page.globalLogic.acceptAuthenticatedUser(page.secondUser);
  page.profile.release();
  await page.edit;
  expect(page.logic.state.editDisplayName).toBe(shown);
}, 30000);

it("shares a loaded profile with the app and keeps a typed draft", async () => {
  const { logic, globalLogic, firstUser, profile, edit } =
    await openProfileEdit();
  const shared = () => globalLogic.state.publicUserProfilesById[firstUser.id];
  expect(shared()).toBeUndefined();
  logic.setEditBio("Typed");
  profile.release();
  await edit;
  expect(shared()).toMatchObject({ name: firstUser.email });
  expect(logic.state.editBio).toBe("Typed");
}, 30000);

it("does not replace a saved profile with an older load", async () => {
  const { logic, globalLogic, firstUser, sql, profile, edit, answerOnServer } =
    await openProfileEdit();
  answerOnServer("update-user-profile");
  const shared = () => globalLogic.state.publicUserProfilesById[firstUser.id];
  logic.setEditBio("Typed");
  await expect(logic.saveUserProfile()).resolves.toBe(true);
  expect(logic.state.profileEditLoadState).toBe("success");
  expect(shared()).toMatchObject({ bio: "Typed" });

  // This answer left the database before the save.
  profile.release();
  await edit;

  expect(shared()).toMatchObject({ bio: "Typed" });
  expect(logic.state.editBio).toBe("Typed");
  const { rows } = await sql.query(
    "select bio from public.user_public_profiles where user_id = $1",
    [firstUser.id],
  );
  expect(rows).toEqual([{ bio: "Typed" }]);
}, 30000);
