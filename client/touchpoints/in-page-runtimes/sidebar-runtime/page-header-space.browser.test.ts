import { expect, it } from "vitest";
import { setupBrowserPage } from "@/features/in-page-ui/ui/error-box/test-browser-page";

declare const stopReserving: () => void;

const PHONE = { width: 390, height: 844, isPhone: true };
const openPage = setupBrowserPage({
  resolveDir: import.meta.dirname,
  contents: `
  import { reservePageHeaderSpace } from "./page-header-space";
  const bar = document.createElement("div");
  bar.style.cssText = "position:fixed;top:0;left:0;right:0;height:66px;pointer-events:none";
  document.documentElement.append(bar);
  globalThis.stopReserving = reservePageHeaderSpace(bar);
`,
});

it("shows the field of a website's full-screen search below the top bar", async () => {
  const page = await openPage(PHONE);
  await page.evaluate(() => {
    const layer = document.createElement("div");
    layer.id = "search";
    layer.style.cssText =
      "position:fixed;inset:0;height:100%;box-sizing:border-box";
    layer.innerHTML = '<input id="field" style="display:block" />';
    document.body.append(layer);
  });
  const field = page.locator("#field");
  await expect.poll(async () => (await field.boundingBox())?.y).toBe(66);
  // The layer still covers the whole page and does not get taller.
  expect(await page.locator("#search").boundingBox()).toEqual({
    x: 0,
    y: 0,
    width: 390,
    height: 844,
  });
});

it("moves a pinned header, and no layer that the padding would make taller", async () => {
  const page = await openPage(PHONE);
  await page.evaluate(() => {
    document.body.innerHTML = `
      <div id="backdrop" style="position:fixed;top:0;left:0;width:100%;height:100vh"></div>
      <header id="header" style="position:fixed;top:0;left:0;right:0;height:40px"></header>`;
  });
  await expect
    .poll(async () => (await page.locator("#header").boundingBox())?.y)
    .toBe(66);
  expect((await page.locator("#backdrop").boundingBox())?.height).toBe(844);
});

it("moves a sticky header in a full-screen layer once, squeezes no video and restores the page", async () => {
  const page = await openPage(PHONE);
  await page.evaluate(() => {
    const fill = "position:fixed;inset:0;height:100%;box-sizing:border-box";
    document.body.innerHTML = `
      <video id="video" style="${fill};width:100%"></video>
      <div id="layer" style="${fill};overflow:auto">
        <header id="header" style="position:sticky;top:0;height:40px"></header>
        <div style="height:3000px"></div>
      </div>`;
  });
  const header = page.locator("#header");
  await expect.poll(async () => (await header.boundingBox())?.y).toBe(66);
  await page.locator("#layer").evaluate((layer) => {
    layer.scrollTop = 500;
  });
  expect((await header.boundingBox())?.y).toBe(66);
  const paddingOf = (id: string) =>
    page.locator(id).evaluate((element) => element.style.paddingTop);
  expect(await paddingOf("#video")).toBe("");
  await page.evaluate(() => stopReserving());
  expect(await paddingOf("#layer")).toBe("");
  expect(await paddingOf("body")).toBe("");
});
