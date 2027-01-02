import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { YoutubePageElement } from "@app/common/features/social-media/utils/youtube-page-elements";
import type { MemexPart } from "../extension/youtube-elements.ts";
import type { LIVE_PAGES } from "../../../scripts/live-youtube-verdict.ts";

export type LivePage = (typeof LIVE_PAGES)[number];

export interface Finding {
  page: LivePage;
  /** YouTube showed this browser something else in place of the page. */
  blocked?: string;
  missing: (YoutubePageElement | MemexPart)[];
}

export const findingsFile = resolve(
  import.meta.dirname,
  "../.artifacts/live-youtube-findings.jsonl",
);

export function recordFinding(finding: Finding): void {
  mkdirSync(dirname(findingsFile), { recursive: true });
  appendFileSync(findingsFile, `${JSON.stringify(finding)}\n`);
}
