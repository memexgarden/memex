import { expect, test } from "vitest";
import { setupBrowserPage } from "@/features/in-page-ui/ui/error-box/test-browser-page";

const openPage = setupBrowserPage({
  resolveDir: import.meta.dirname,
  additionalSources: ["landing-page/ui/**/*"],
  contents: `
    import { createElement as h } from "react";
    import { createRoot } from "react-dom/client";
    import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
    import { ThemeProvider } from "@/features/ui-theme/ui/provider";
    import { HeroPreview } from "./hero-preview";
    const preview = h(HeroPreview, {
      dashboardUrl: "about:blank", summaryUrl: "about:blank", notesUrl: "about:blank"
    });
    createRoot(document.getElementById("root")).render(
      h("main", {"data-landing-scroll-viewport": true, style:{height:"min(400px, 100svh)", overflow:"auto"}},
        h("header", {style:{height:"48px", position:"sticky", top:0}}),
        h("div", {style:{height:"200px"}}),
        h(FrontendAppProvider, {app:{services:{logger:console}}}, h(ThemeProvider, {}, preview)),
        h("div", {style:{height:"500px"}})
      )
    );
  `,
});

test.each([320, 440])(
  "keeps the agent reply and tabs usable in a 568 × %i landscape window",
  async (height) => {
    const page = await openPage({ width: 568, height, isPhone: true });
    expect(await page.pageErrors()).toEqual([]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("tab", { name: "Ask your agent" }).tap();
    const reply = page.getByText(/The IAEA describes/);
    await page.getByText(/by power output/).waitFor({ timeout: 12000 });
    const visibleHeight = await reply.evaluate(
      (el) =>
        new Promise<number>((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry!.intersectionRect.height);
          });
          observer.observe(el);
        }),
    );
    expect(visibleHeight).toBeGreaterThan(12);
    const tabs = await page.getByRole("tablist").boundingBox();
    expect(tabs?.y).toBeGreaterThanOrEqual(48);
  },
  20000,
);
