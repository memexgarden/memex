// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { showStartupError } from "./show-startup-error";

const html = readFileSync(resolve(__dirname, "index.html"), "utf8");
const selfHostedHtml = readFileSync(
  resolve(__dirname, "../self-hosting/web/index.template.html"),
  "utf8",
);
const MESSAGE = "Could not load Memex. Reload the page to try again.";
const alertText = () => document.querySelector("[role=alert]")?.textContent;

const readStartupScript = (page: string) =>
  [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1] ?? "")
    .find((source) => source.includes("startup-error"));
const script = readStartupScript(html);
// The page runs this script one time, before its module entry.
new Function(script ?? "")();

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
});

function failEntry(): void {
  const entry = document.createElement("script");
  entry.type = "module";
  document.body.append(entry);
  entry.dispatchEvent(new Event("error"));
}

it("shows a message when the entry of an empty page does not load", () => {
  failEntry();
  expect(alertText()).toBe(MESSAGE);
});

it("shows one message and keeps the failure when a later import fails", () => {
  const failure = new Error("Failed to fetch module");
  expect(() => showStartupError(failure)).toThrow(failure);
  expect(() => showStartupError(failure)).toThrow(failure);
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);
  expect(alertText()).toBe(MESSAGE);
});

it("keeps a page that was rendered on the server", () => {
  document.getElementById("root")!.innerHTML = "<h1>Memex</h1>";
  failEntry();
  expect(alertText()).toBeUndefined();
});

it("has the same message on a self-hosted page, before its entry", () => {
  expect(script).toBeDefined();
  expect(readStartupScript(selfHostedHtml)).toBe(script);
  expect(selfHostedHtml.indexOf(script ?? "")).toBeLessThan(
    selfHostedHtml.indexOf('<script type="module"'),
  );
});
