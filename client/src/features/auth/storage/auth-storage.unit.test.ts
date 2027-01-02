// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { AuthStorage } from "./auth-storage";

test("reads the session of this browser, also when its text is damaged", () => {
  const storage = new AuthStorage({ sessionStorage: null, localStorage });
  expect(storage.getStoredSession("session")).toBeNull();
  const session = { user: { id: "a" } };
  localStorage.setItem("session", JSON.stringify(session));
  expect(storage.getStoredSession("session")).toEqual(session);
  localStorage.setItem("session", "not readable");
  expect(storage.getStoredSession("session")).toEqual({});
  const noStorage = { sessionStorage: null, localStorage: null };
  expect(new AuthStorage(noStorage).getStoredSession("session")).toBeNull();
});
