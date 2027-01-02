import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { landingStyles } from "../../client/build-config/landing-styles.mjs";

export async function fixtureAt(base, section) {
  mkdirSync(".cache", { recursive: true });
  const dir = mkdtempSync(resolve(".cache/landing-base-"));
  try {
    const archive = join(dir, "source.tar");
    execFileSync("git", [
      "archive",
      "-o",
      archive,
      base,
      "client/src",
      "common/src",
      ...(section === "pricing" ? ["server/database/migrations"] : []),
      "client/tsconfig.json",
      "tsconfig.json",
    ]);
    execFileSync("tar", ["-xf", archive, "-C", dir]);
    return await fixture(dir, section);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function fixture(dir, section) {
  const client = resolve(dir, "client");
  const features = join(client, "src/features");
  const hero = section === "hero-preview";
  const assets = readdirSync(join(client, "src/files/icons")).filter((name) =>
    /\.(svg|png|webp|ico|jpg)$/.test(name),
  );
  // SVG data URLs must also work inside the quoted CSS mask of monochrome icons.
  const images = Object.fromEntries(
    assets.map((name) => {
      const type =
        { svg: "svg+xml", jpg: "jpeg", ico: "x-icon" }[
          name.split(".").at(-1)
        ] ?? name.split(".").at(-1);
      return [
        "/public/files/icons/" + name,
        "data:image/" +
          type +
          ";base64," +
          readFileSync(join(client, "src/files/icons", name), "base64"),
      ];
    }),
  );
  // Older comparisons render the static pricing table without a catalog.
  const pricing =
    !hero &&
    existsSync(join(features, "entitlements/ui/prices-global-plugin.ts"));
  const migrations = join(dir, "server/database/migrations");
  const file =
    pricing &&
    readdirSync(migrations).find((name) => name.endsWith("_price_catalog.sql"));
  if (pricing && !file) throw new Error("Missing price catalog migration");
  const catalog = file
    ? JSON.parse(
        readFileSync(join(migrations, file), "utf8").split("$json$")[1],
      )
    : null;
  const contents = `
    import {ICON_EXT_PATH_REGISTRY} from "@/features/icons/utils/constants";
    const assets=${JSON.stringify(images)};
    const icons=Object.fromEntries(Object.entries(ICON_EXT_PATH_REGISTRY).map(([name,url])=>[name,assets[url]]));
    import {createRoot} from "react-dom/client";
    import {GlobalLogicProvider} from "@/features/core/ui/global-logic-provider";
    ${
      pricing
        ? `
      import {Effect} from "effect";
      import {publishedPrices} from "@app/common/features/core/utils/billing/memex-services-prices";
      const prices = publishedPrices({version:"v1", rates:${JSON.stringify(catalog)}});
      const adminUpdate = {getPrices: () => Effect.succeed(prices)};
    `
        : "const adminUpdate = undefined;"
    }

    import {FrontendAppProvider} from "@/features/core/ui/frontend-app-context";
    import {ThemeProvider} from "@/features/ui-theme/ui/provider";
    ${
      hero
        ? 'import {HeroPreview} from "@/features/landing-page/ui/hero-preview";'
        : `
      import {WebsitePricing} from "@/features/entitlements/ui/website-pricing";
      import {MarketingPricingLogic} from "@/features/entitlements/ui/marketing-pricing-logic";
      import {ExtUIContext} from "@/features/core/live/ui/context-provider";
      import {BrowserPricingNavigationService} from ${JSON.stringify(resolve("client/src/features/entitlements/services/browser-pricing-navigation-service.ts"))};
      const navigation = new BrowserPricingNavigationService();
      const pricingLogic = new MarketingPricingLogic({navigation, initialInputs:{}, services:{logger:console}});
    `
    }
    createRoot(document.querySelector("#root")).render(
      <FrontendAppProvider app={{api:{background:null},services:{logger:console, adminUpdate}}}>
        <GlobalLogicProvider>
        <ThemeProvider icons={icons} theme={document.documentElement.className}>
          ${
            hero
              ? '<HeroPreview dashboardUrl="about:blank" summaryUrl="about:blank" notesUrl="about:blank" />'
              : `<ExtUIContext.Provider value={{services:{clipboard:{copyText:async text=>navigator.clipboard.writeText(text)}},bgModules:{}}}>
            <WebsitePricing pricingLogic={pricingLogic} />
          </ExtUIContext.Provider>`
          }
        </ThemeProvider>
        </GlobalLogicProvider>
      </FrontendAppProvider>
    );`;
  const bundle = await build({
    stdin: { contents, resolveDir: client, loader: "tsx" },
    tsconfig: join(client, "tsconfig.json"),
    bundle: true,
    minify: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
    loader: {
      ".png": "dataurl",
      ".svg": "dataurl",
      ".webp": "dataurl",
      ".css": "empty",
    },
  });
  return { css: await landingStyles(features), js: bundle.outputFiles[0].text };
}
