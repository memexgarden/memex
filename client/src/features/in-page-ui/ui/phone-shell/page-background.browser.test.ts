import { expect, it } from "vitest";
import { setupBrowserPage } from "../error-box/test-browser-page";

const openPage = setupBrowserPage({
  resolveDir: import.meta.dirname,
  contents: `
  import { followPageBackground } from "./page-background";
  const bars = document.createElement("div");
  bars.id = "bars";
  document.documentElement.append(bars);
  followPageBackground(bars);
`,
});

const LIGHT_CANVAS = "rgb(255, 255, 255)";

it("follows the website's background, also when its theme changes", async () => {
  const page = await openPage({ width: 390, height: 844, isPhone: true });
  const color = () =>
    page
      .locator("#bars")
      .evaluate((bars) =>
        bars.style.getPropertyValue("--memex-page-background"),
      );
  await page.addStyleTag({
    content: `
      html, body { background: transparent }
      html.dark { background: rgb(1, 2, 3) }
      html.dark-canvas { color-scheme: dark }
      html[data-bs-theme="dark"] { background: rgb(5, 5, 5) }
      html.black { background: rgb(0, 0, 0) }
      html.fading { background: rgb(9, 9, 9); transition: background-color 200ms }
      body.sepia { background: rgb(4, 5, 6) }
      @media (prefers-color-scheme: dark) { html.auto { background: rgb(7, 8, 9) } }`,
  });
  const setClass = (root: string, body: string) =>
    page.evaluate(
      ([rootClass, bodyClass]) => {
        document.documentElement.className = rootClass!;
        document.body.className = bodyClass!;
      },
      [root, body],
    );
  await setClass("plain", "");
  await expect.poll(color).toBe(LIGHT_CANVAS);
  await setClass("dark", "");
  await expect.poll(color).toBe("rgb(1, 2, 3)");
  await setClass("dark-canvas", "");
  await expect.poll(color).not.toBe(LIGHT_CANVAS);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-bs-theme", "dark"),
  );
  await expect.poll(color).toBe("rgb(5, 5, 5)");
  await page.evaluate(() =>
    document.documentElement.removeAttribute("data-bs-theme"),
  );
  await setClass("black", "");
  await expect.poll(color).toBe("rgb(0, 0, 0)");
  await setClass("fading", "");
  await expect.poll(color).toBe("rgb(9, 9, 9)");
  await setClass("dark", "sepia");
  await expect.poll(color).toBe("rgb(4, 5, 6)");
  await setClass("auto", "");
  await expect.poll(color).toBe(LIGHT_CANVAS);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(color).toBe("rgb(7, 8, 9)");
});
