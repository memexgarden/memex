import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { SHORT_FIXTURE_ID } from "./test-media-transcription-server";

it("computes the target duration beyond the function argument limit", async () => {
  const playlist = new URL(
    `./test-fixtures/${SHORT_FIXTURE_ID}/audio.m3u8`,
    import.meta.url,
  );
  const source = await readFile(playlist, "utf8");
  const worker = new URL("./hls-playlist.mjs", import.meta.url);
  const { parseRemoteHlsMediaPlaylist, buildSubsetHlsPlaylistContents } =
    await import(worker.href);
  const { segmentEntries } = parseRemoteHlsMediaPlaylist({
    mediaPlaylistContents: source,
    mediaPlaylistUrl: playlist.href,
  });
  const output = buildSubsetHlsPlaylistContents({
    mediaSequence: 0,
    segments: Array.from(
      { length: 200_000 },
      (_, index) => segmentEntries[index % segmentEntries.length],
    ),
  });
  const target = source
    .split("\n")
    .find((line) => line.startsWith("#EXT-X-TARGETDURATION:"));
  expect(output.split("\n", 4)).toContain(target);
});
