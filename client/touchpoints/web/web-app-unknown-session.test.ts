// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { getWebAppInnerBootState } from "./web-app-boot-state";
import { openPage } from "./test-fixtures/web-app-inner-page";

const UNKNOWN_SESSION = { user: null, hasAuthSession: null };

it.each([
  { pathname: "/dashboard", renderBeforeLoad: true, loadState: "success" },
  { pathname: "/dashboard", renderBeforeLoad: false, loadState: "error" },
  { pathname: "/search", renderBeforeLoad: false, loadState: "success" },
  { pathname: "/get-started", renderBeforeLoad: false, loadState: "success" },
] as const)(
  "says that the account cannot be reached on $pathname after a load with $loadState",
  async (inputs) => {
    const page = await openPage({ ...UNKNOWN_SESSION, ...inputs });
    expect(
      getWebAppInnerBootState(page.initialInputs, page.logic.state),
    ).toMatchObject({
      showAccountUnreachable: true,
      redirectToAuth: false,
      renderChildren: false,
      showBlockingLoader: false,
    });
  },
);

it.each([
  { pathname: "/auth", search: "" },
  { pathname: "/invite", search: "?key=key-1" },
  { pathname: "/dashboard", search: "?invite=token-1" },
])("keeps $pathname$search open without a known session", async (inputs) => {
  const page = await openPage({ ...UNKNOWN_SESSION, ...inputs });
  const boot = getWebAppInnerBootState(page.initialInputs, page.logic.state);
  expect(boot.renderChildren).toBe(true);
  expect(boot.showAccountUnreachable).toBeUndefined();
});
