import recordedVideo from "../../../server/src/features/youtube/testing/youtube-video-info-DIa0MYJzM5I-response.json" with { type: "json" };
import recordedTranscript from "../../../server/src/features/youtube/testing/youtube-transcript-DIa0MYJzM5I-response.json" with { type: "json" };

// Titles and author names from YouTube oEmbed for these public videos.
const videos = {
  eRsGyueVLvQ: {
    title: "Sintel - Open Movie by Blender Foundation",
    channel_title: "Blender",
  },
  qO_k1cFiMBM: {
    title: "The Creepiest Island in GTA 6",
    channel_title: "MapCraft",
  },
  "1Ja_fqUehHA": {
    title: "My Hamstring Method #stayflexy",
    channel_title: "MovementbyDavid",
  },
};

/** The scenarios need a configured provider that fails for these videos. */
const failingVideos = new Set([
  // The sidebar error scenario.
  "43mvpb1Ujpo",
  // The next video scenarios: the backend must not answer about these two.
  "aqz-KE-bpKQ",
  "WhWc3b3KhnY",
]);

/** "Me at the zoo". The extension scenarios of this video expect no recording. */
const UNRECORDED_VIDEO = "jNQXAC9IVRw";

/** The recorded answers, in the envelope of the managed provider. */
export function recordedYoutubeReply(path: string, query: URLSearchParams) {
  const isVideo = query.get("id") === recordedVideo.id;
  if (path === "/v1/youtube/videos/details" && isVideo)
    return Response.json({ youtube: recordedVideo });
  if (path === "/v1/youtube/videos/transcript" && isVideo)
    return Response.json({
      transcript: recordedTranscript.transcript.map(
        ({ text, startMs, endMs }) => ({
          text,
          start_ms: Number(startMs),
          duration_ms: Number(endMs) - Number(startMs),
        }),
      ),
    });
  const id = query.get("id") ?? "";
  if (path === "/v1/youtube/videos/transcript") {
    if (failingVideos.has(id)) return Response.error();
    // The provider answers 404 for a video without captions.
    if (id === UNRECORDED_VIDEO || Object.hasOwn(videos, id))
      return new Response(null, { status: 404 });
  }
  // The recording of the video names its channel. It has no more about it.
  if (
    path === "/v1/youtube/channels/details" &&
    query.get("channelId") === recordedVideo.channelId
  )
    return Response.json({
      youtube: {
        channelId: recordedVideo.channelId,
        title: recordedVideo.channelTitle,
      },
    });
}

export function answerYoutubeVideo(request: Request): Response {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (request.method === "GET" && id) {
    if (failingVideos.has(id)) return Response.error();
    if (id === UNRECORDED_VIDEO) {
      return new Response(null, { status: 404 });
    }
    if (Object.hasOwn(videos, id)) {
      return Response.json({ id, ...videos[id as keyof typeof videos] });
    }
  }
  console.error(`[fake-openrouter] No recording for ${request.method} ${url}`);
  return Response.error();
}
