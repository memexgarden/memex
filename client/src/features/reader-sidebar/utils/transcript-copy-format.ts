import { parseTimestamp } from "@app/common/features/core/utils/format-time";
import type { TranscriptSegment } from "@app/common/features/transcript-display/types";

function escapeTranscriptHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The transcript as Markdown and HTML lists that link each section to its time. */
export function formatTranscriptForCopy({
  transcript,
  sourceUrl,
}: {
  transcript: TranscriptSegment[];
  sourceUrl: string;
}): { markdown: string; html: string } {
  const url = new URL(sourceUrl);
  const lines = transcript.map((segment) => {
    const seconds =
      typeof segment.offset === "string"
        ? parseTimestamp(segment.offset)
        : segment.offset;
    url.searchParams.set("t", `${Math.floor(seconds)}s`);
    return {
      offset: String(segment.offset),
      text: segment.text,
      timestampUrl: url.href,
    };
  });
  const markdown = lines
    .map((line) => `- [${line.offset}](${line.timestampUrl}) ${line.text}`)
    .join("\n");
  const html = `<ul>${lines
    .map(
      (line) =>
        `<li><a href="${escapeTranscriptHtml(line.timestampUrl)}">${escapeTranscriptHtml(line.offset)}</a> ${escapeTranscriptHtml(line.text)}</li>`,
    )
    .join("")}</ul>`;

  return { markdown, html };
}
