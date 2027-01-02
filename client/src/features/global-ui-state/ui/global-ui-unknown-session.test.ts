import { expect, it } from "vitest";
import { openAppWithStoredSession } from "./test-fixtures/stored-session-app";

const BOOT_BUNDLE = "memex_get_current_user_boot_bundle";
const ACCOUNT_NOT_READ = {
  loadState: "success",
  user: null,
  hasAuthSession: true,
};

it("does not take a session that it cannot read for a sign-out", async () => {
  const { globalLogic, server, firstUser } = await openAppWithStoredSession({
    isOffline: true,
  });

  await globalLogic.refreshGlobalState();
  expect(globalLogic.state).toMatchObject({
    loadState: "success",
    user: null,
    hasAuthSession: null,
  });

  server.isOffline = false;
  await globalLogic.refreshGlobalState({ force: true });
  expect(globalLogic.state).toMatchObject({
    user: { id: firstUser.id },
    hasAuthSession: true,
  });
}, 30_000);

it("keeps the session when only the start read of the account fails", async () => {
  const { globalLogic, failRequests } = await openAppWithStoredSession();
  failRequests(BOOT_BUNDLE);

  await globalLogic.refreshGlobalState();

  expect(globalLogic.state).toMatchObject(ACCOUNT_NOT_READ);
}, 30_000);

it("keeps the session when the start read finds no profile and the next read fails", async () => {
  const { globalLogic, failRequests, removeProfile } =
    await openAppWithStoredSession();
  await removeProfile();
  failRequests("memex_get_page_user_profile");

  await globalLogic.refreshGlobalState();

  expect(globalLogic.state).toMatchObject(ACCOUNT_NOT_READ);
}, 30_000);

it("shows a sign-out when the session ends during a failed account read", async () => {
  const { globalLogic, holdProfileRow, auth, signOutElsewhere } =
    await openAppWithStoredSession();
  const read = holdProfileRow(BOOT_BUNDLE);
  const load = globalLogic.refreshGlobalState();
  await read.reached;
  signOutElsewhere();
  await expect.poll(() => auth.getCurrentAuthUser()).toBeNull();
  read.fail(new TypeError("Failed to fetch"));
  await load;

  expect(globalLogic.state).toMatchObject({
    loadState: "success",
    user: null,
    hasAuthSession: false,
  });
}, 30_000);
