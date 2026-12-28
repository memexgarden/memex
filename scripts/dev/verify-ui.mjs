import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { scheduleScript, withStallWatch } from "../dev-slot.ts";
import { digest, hasCaptures, recordCaptures } from "./ui-evidence-cache.mjs";
import { uiPlan } from "./ui-plan.mjs";
import { phase } from "./release-timing.mjs";

const { values } = parseArgs({
  options: {
    page: { type: "string", default: "landing" },
    section: { type: "string", default: "all" },
    base: { type: "string", default: "origin/main" },
    changed: { type: "boolean" },
    plan: { type: "boolean" },
  },
});
const available = ["hero-preview", "pricing"];
if (
  values.page !== "landing" ||
  !["all", ...available].includes(values.section)
)
  throw new Error("Use --page landing --section hero-preview|pricing|all");
const plan = await uiPlan(values.base);
const sections = values.changed
  ? plan.sections
  : values.section === "all"
    ? available
    : [values.section];
const log = (line) => process.stdout.write("[verify:ui] " + line + "\n");
const output = ".cache/ui-evidence/landing";
log(`${plan.risk} review. Sections: ${sections.join(", ") || "none"}.`);

if (values.plan || !sections.length) process.exit(0);
const receipt = join(output, "verified.json");
function snapshot() {
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  if (git("status", "--porcelain")) return null;
  return JSON.stringify([
    plan.base,
    plan.risk,
    sections,
    git("rev-parse", "HEAD^{tree}"),
    process.version,
    process.platform,
    process.arch,
  ]);
}
const inputs = snapshot();
if (inputs && hasCaptures(receipt, inputs)) {
  log("Reusing verified captures. " + output + "/evidence.md");
  process.exit(0);
}
process.env.MEMEX_UI_QUEUED_AT ??= String(Date.now());
scheduleScript("verify-ui");
await withStallWatch(verify);

async function verify() {
  const start = Date.now();
  phase("UI queue", Number(process.env.MEMEX_UI_QUEUED_AT))();
  rmSync(receipt, { force: true });
  const finish = phase("UI verification");
  const { fixture, fixtureAt } = await import("./landing-fixture.mjs");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const summary = [
    `## Landing page evidence\n\nBase \`${plan.base}\`. ${plan.risk} review. Chromium, reduced motion. Demo frames use offline placeholders.\n`,
    "| State | Before | After |",
    "| --- | --- | --- |",
  ];
  const results = [];
  try {
    mkdirSync(output, { recursive: true });
    rmSync(join(output, "evidence.md"), { force: true });
    for (const section of sections) {
      for (const side of ["before", "after"]) {
        const { js, css } =
          side === "before"
            ? await fixtureAt(plan.base, section)
            : await fixture(".", section);
        const key = createHash("sha256")
          .update(js)
          .update(css)
          .update(readFileSync(import.meta.filename))
          .update(browser.version())
          .update(section + plan.risk)
          .digest("hex");
        const dir = join(output, section, side);
        const manifest = join(dir, "manifest.json");
        if (existsSync(manifest)) {
          const saved = JSON.parse(readFileSync(manifest, "utf8"));
          if (
            saved.key === key &&
            saved.rows.length ===
              (section === "pricing"
                ? 8
                : plan.risk === "cosmetic"
                  ? 16
                  : 24) &&
            saved.rows.every(
              (row) =>
                existsSync(join(dir, row.image)) &&
                row.hash === digest(join(dir, row.image)),
            )
          ) {
            log("Reusing " + section + " " + side);
            results.push(
              ...saved.rows.map((row) => ({ ...row, section, side })),
            );
            continue;
          }
        }
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const rows = [];
        for (const [width, height] of [
          [1280, 720],
          [390, 844],
          ...(section === "hero-preview" && plan.risk !== "cosmetic"
            ? [[568, 320]]
            : []),
        ]) {
          for (const theme of ["light", "dark"]) {
            const page = await browser.newPage({
              viewport: { width, height },
              colorScheme: theme,
              reducedMotion: "reduce",
              hasTouch: width < 768,
            });
            const errors = [];
            page.on("pageerror", (error) => errors.push(error));
            page.setDefaultTimeout(8000);
            await page.route("**/*", (route) => route.abort());
            const hero = section === "hero-preview";
            const header = hero
              ? '<header style="height:48px;position:sticky;top:0;z-index:10;background:var(--background)">Memex</header><div style="height:180px"></div>'
              : "";
            await page.setContent(
              `<!doctype html><html class="${theme}"><style>${css}
               *,*::before,*::after{transition:none!important;animation:none!important}
               </style><body>
               <main data-landing-scroll-viewport="true" style="${hero ? "height:100svh;overflow:auto" : ""}">
                 ${header}
                 <div id="root" style="display:flex;justify-content:center;container-type:inline-size;margin:auto;width:calc(100% - 32px);max-width:1152px"></div>
                 <div style="height:100vh"></div>
               </main></body></html>`,
            );
            await page.addScriptTag({ content: js });
            const tabs = page.getByRole("tab");
            await tabs.first().waitFor();
            if ((await tabs.count()) !== (section === "hero-preview" ? 4 : 2))
              throw new Error("Missing " + section + " tabs");
            await page.evaluate(() => globalThis.document.fonts.ready);
            for (const [index, tab] of (await tabs.all()).entries()) {
              if (width < 768) await tab.tap();
              else await tab.click();
              const name = await tab.innerText();
              if ((await tab.getAttribute("aria-selected")) !== "true")
                throw new Error(name + " did not activate");
              const id = await tab.getAttribute("aria-controls");
              if (!id) throw new Error("Missing panel for " + name);
              const panel = page.locator('[role="tabpanel"][id="' + id + '"]');
              await panel.waitFor();
              if (section === "pricing")
                await panel.getByRole("row").last().waitFor();
              else if (index === 1) await panel.locator("p").last().waitFor();
              else await panel.locator("iframe").waitFor();
              await page.evaluate(() =>
                Promise.all(
                  Array.from(globalThis.document.images, (img) => img.decode()),
                ),
              );
              const dimensions = await tab.evaluate((el) => {
                const tabs = el
                  .closest("[role=tablist]")
                  .getBoundingClientRect();
                const viewport = globalThis.document.querySelector("main");
                const style = globalThis.getComputedStyle(el);
                return {
                  left: tabs.left,
                  right: tabs.right,
                  top: tabs.top,
                  scrollWidth: viewport.scrollWidth,
                  selected: el.getAttribute("aria-selected"),
                  color: style.color,
                  background: style.backgroundColor,
                  gap: style.gap,
                  border: style.borderWidth,
                };
              });
              const image = `${width}-${theme}-${index}.png`;
              await (
                section === "pricing" ? page.locator("#root") : page
              ).screenshot({
                path: join(dir, image),
                animations: "disabled",
              });
              rows.push({
                image,
                hash: digest(join(dir, image)),
                name,
                width,
                height,
                theme,
                ...dimensions,
                overflow:
                  dimensions.scrollWidth > width + 1 ||
                  dimensions.left < -1 ||
                  dimensions.right > width + 1,
              });
            }
            if (plan.risk !== "cosmetic") {
              await tabs.last().focus();
              await page.keyboard.press("ArrowLeft");
              await page.keyboard.press("Enter");
              const previous = tabs.nth((await tabs.count()) - 2);
              if ((await previous.getAttribute("aria-selected")) !== "true")
                throw new Error("Keyboard navigation failed in " + section);
            }
            await page.close();
            if (errors.length) throw errors[0];
          }
        }
        writeFileSync(manifest, JSON.stringify({ key, rows }, null, 2));
        results.push(...rows.map((row) => ({ ...row, section, side })));
      }
    }
    const regressions = [];
    for (const after of results.filter((row) => row.side === "after")) {
      const before = results.find(
        (row) =>
          row.side === "before" &&
          row.section === after.section &&
          row.image === after.image,
      );
      if (!before) throw new Error("Missing baseline for " + after.image);
      const link = (row) =>
        `[${row.overflow ? "overflow" : "view"}](${row.section}/${row.side}/${row.image})`;
      summary.push(
        `| ${after.name} · ${after.width} × ${after.height} · ${after.theme} | ${link(before)} | ${link(after)} |`,
      );
      if (after.overflow && !before.overflow) regressions.push(after.image);
    }
    writeFileSync(join(output, "evidence.md"), summary.join("\n") + "\n");
    log(
      `${results.length} captures in ${(Date.now() - start) / 1000}s after ${(start - Number(process.env.MEMEX_UI_QUEUED_AT)) / 1000}s queued. ${output}/evidence.md`,
    );
    if (regressions.length)
      throw new Error("New horizontal overflow: " + regressions.join(", "));
    if (inputs) {
      if (snapshot() !== inputs)
        throw new Error("Checkout changed while capturing evidence.");
      const paths = [
        join(output, "evidence.md"),
        ...results.flatMap((row) => [
          join(output, row.section, row.side, row.image),
          join(output, row.section, row.side, "manifest.json"),
        ]),
      ];
      recordCaptures(receipt, inputs, paths);
    }
    finish();
  } catch (error) {
    finish(1);
    throw error;
  } finally {
    await browser.close();
  }
}
