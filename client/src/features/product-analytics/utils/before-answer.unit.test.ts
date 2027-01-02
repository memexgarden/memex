import { Effect } from "effect";
import { expect, test } from "vitest";
import { readBeforeAnswer } from "./before-answer";

const read = (
  country: string | null,
  {
    page = {},
    server = "hosted",
  }: { page?: object | null; server?: "hosted" | "self-hosted" } = {},
) =>
  Effect.runPromise(
    readBeforeAnswer({
      server,
      page: page && { navigator: {}, ...page },
      country: { read: () => Effect.succeed(country) },
    }),
  );

test("connects a visit without asking only outside Europe", async () => {
  for (const country of ["US", "CA", "JP", "TR", "UA"])
    expect(await read(country)).toBe("connected");
  // Germany, France with Reunion, Iceland, the United Kingdom, Switzerland.
  for (const country of ["DE", "FR", "RE", "IS", "GB", "CH"])
    expect(await read(country)).toBe("counted");
  expect(await read(null)).toBe("counted");
});

test("asks first in a browser that refuses all tracking", async () => {
  const navigator = { globalPrivacyControl: true };
  expect(await read("US", { page: { navigator } })).toBe("counted");
});

test("sends nothing before an answer in the mobile app, the extension and on a self-hosted server", async () => {
  expect(await read("US", { page: { ReactNativeWebView: {} } })).toBe(
    "nothing",
  );
  expect(await read("US", { server: "self-hosted" })).toBe("nothing");
  expect(await read("US", { page: null })).toBe("nothing");
});
