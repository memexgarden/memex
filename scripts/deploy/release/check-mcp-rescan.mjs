/* oxlint-disable no-console */
import { execFileSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeMcpToolsHash } from "./mcp-tools-hash.mjs";

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const productSha = process.env.PRODUCT_SHA;
  const previousSha = (process.env.PREVIOUS_SHA || "").trim();
  const { hash: newHash } = await computeMcpToolsHash({ ref: productSha });
  let oldHash = "";
  if (previousSha) {
    try {
      execFileSync("git", ["cat-file", "-e", `${previousSha}^{commit}`], {
        stdio: "ignore",
      });
      oldHash = (await computeMcpToolsHash({ ref: previousSha })).hash;
    } catch {
      oldHash = "";
    }
  }
  if (newHash === oldHash) {
    console.log("MCP tools are unchanged since the last backend release.");
    process.exit(0);
  }
  console.log(
    "::warning title=ChatGPT MCP rescan needed::The MCP tools changed. Open https://platform.openai.com/plugins and click Rescan on the Memex plugin.",
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "## ChatGPT MCP rescan needed",
        "",
        "This backend release changed the MCP tools. OpenAI has no rescan API, so open the Memex plugin at https://platform.openai.com/plugins and click **Rescan**. Without it, ChatGPT picks up the change at its next daily scan.",
        "",
      ].join("\n"),
    );
  }
}
