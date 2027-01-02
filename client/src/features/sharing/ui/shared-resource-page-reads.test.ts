import { describe, expect, it } from "vitest";
import { getFailedRequestMessage } from "@/features/cloud-functions/utils/cloud-function-response-error";
import { getSharedResourceErrorMessage } from "./shared-resource-page-logic";
import {
  RESOURCE,
  resource,
  setupSharedPage,
  VISITED,
} from "./test-shared-resource-page";

const link = (sharedResourceId: string) => ({ sharedResourceId });

it("keeps the newer resource when the older read ends last", async () => {
  const { logic, inputs, hold, cloud } = await setupSharedPage();
  const old = hold(RESOURCE);
  await logic.initialize();
  await old.started;
  cloud.setMockResponse(RESOURCE, resource("shared-2"));
  logic.receiveInputs({ ...inputs, sharedResourceId: "shared-2" });
  await expect.poll(() => logic.state.loadState).toBe("success");
  old.answer.reject(new Error("Old link failed"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(logic.state.resource?.sharedResourceId).toBe("shared-2");
  expect(logic.state.errorMessage).toBeNull();
});

it("reads the visited links again for another account and stops the old read", async () => {
  const { logic, inputs, hold, cloud, signals, globalLogic, secondUser } =
    await setupSharedPage();
  const old = hold(VISITED);
  await logic.initialize();
  await old.started;
  cloud.setMockResponse(VISITED, { links: [link("new")] });
  logic.receiveInputs({ ...inputs, currentUserId: secondUser.id });
  await expect
    .poll(() => logic.state.visitedSharedLinks)
    .toEqual([link("new")]);
  expect(signals(VISITED)[0]?.aborted).toBe(true);
  old.answer.resolve({ links: [link("old")] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(globalLogic.state.visitedSharedLinks).toEqual([link("new")]);
});

it("shows no link of the earlier account when the links of the next one fail", async () => {
  const app = await setupSharedPage({ links: [link("first")] as never });
  const { cloud, globalLogic, inputs, logic, secondUser } = app;
  await logic.initialize();
  await expect
    .poll(() => logic.state.visitedSharedLinks)
    .toEqual([link("first")]);

  await app.switchTo(app.second);
  cloud.setMockResponse(VISITED, async () => {
    throw new Error("Server unavailable");
  });
  globalLogic.acceptAuthenticatedUser(secondUser);
  logic.receiveInputs({
    ...inputs,
    currentUserId: secondUser.id,
    visitedSharedLinks: globalLogic.state.visitedSharedLinks,
  });

  await expect
    .poll(() => logic.state.visitedSharedLinksLoadState)
    .toBe("error");
  expect(logic.state.visitedSharedLinks).toEqual([]);
});

it("shows the error of a failed read", async () => {
  const { logic, cloud } = await setupSharedPage();
  cloud.setMockResponse(RESOURCE, async () => {
    throw new Error("Link revoked");
  });
  await logic.initialize();
  await expect.poll(() => logic.state.loadState).toBe("error");
  expect(logic.state.errorMessage).toBe("Link revoked");
});

it("releases the visited links read when the page closes", async () => {
  const { logic, hold, signals, globalLogic } = await setupSharedPage();
  const before = globalLogic.state.visitedSharedLinks;
  const read = hold(VISITED);
  await logic.initialize();
  await read.started;
  await logic.cleanup();
  await expect.poll(() => signals(VISITED)[0]?.aborted).toBe(true);
  read.answer.resolve({ links: [link("late")] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(globalLogic.state.visitedSharedLinks).toEqual(before);
});

it("shows an empty list at once when a loaded list of the account is empty", async () => {
  const app = await setupSharedPage();
  app.hold(VISITED);
  expect(app.globalLogic.state.visitedSharedLinks).toBeNull();
  await app.logic.initialize();
  expect(app.logic.state.visitedSharedLinksLoadState).toBe("running");

  app.globalLogic.setVisitedSharedLinks([]);
  const next = app.openPage();
  await next.initialize();

  expect(next.state).toMatchObject({
    visitedSharedLinks: [],
    visitedSharedLinksLoadState: "success",
  });
});

it("keeps the loaded links after a failed refresh, and loads them again on retry", async () => {
  const { cloud, globalLogic, openPage } = await setupSharedPage();
  globalLogic.setVisitedSharedLinks([link("cached")] as never);
  cloud.setMockResponse(VISITED, async () => {
    throw new Error("Server unavailable");
  });
  const logic = openPage();
  await logic.initialize();
  await expect
    .poll(() => logic.state.visitedSharedLinksLoadState)
    .toBe("error");
  expect(logic.state).toMatchObject({
    visitedSharedLinks: [link("cached")],
    visitedSharedLinksError: "Server unavailable",
  });

  cloud.setMockResponse(VISITED, { links: [link("new")] });
  logic.retryVisitedSharedLinks();

  await expect
    .poll(() => logic.state.visitedSharedLinks)
    .toEqual([link("new")]);
  expect(logic.state).toMatchObject({
    visitedSharedLinksLoadState: "success",
    visitedSharedLinksError: null,
  });
});

describe("the message of a shared link that does not open", () => {
  const failed = (reason: string | null) =>
    getFailedRequestMessage(
      new Response(null, { status: 500, statusText: "Internal Server Error" }),
      reason,
    );

  // The refusals that the backend gives for a shared link.
  it.each([
    "Invalid shared resource token",
    "Invalid shared search token",
    "Shared resource not found",
    "Shared library entry not found",
    "Shared search access not granted",
  ])("calls the link invalid when the backend says: %s", (reason) => {
    expect(getSharedResourceErrorMessage(failed(reason))).toBe(
      "This shared link is invalid, expired, or has been revoked.",
    );
  });

  it("does not call the link invalid when the backend only failed", () => {
    for (const message of [failed(null), failed("Connection terminated")]) {
      expect(getSharedResourceErrorMessage(message)).toBe(message);
    }
  });
});
