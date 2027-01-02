import { expect, it } from "vitest";
import { YoutubeVideoUnavailableError } from "../../youtube/types";
import { buildUnavailableVideoPagePayload } from "./build-unavailable-video-page-payload";

const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const GONE = "This video is private on YouTube.";

it.each([
  ["(235) Meditations - YouTube", "Meditations", `${GONE}\n\nAbout the video`],
  ["Learn YouTube - YouTube", "Learn YouTube", `${GONE}\n\nAbout the video`],
  ["- YouTube", "Unavailable YouTube video", GONE],
  ["(3) YouTube", "Unavailable YouTube video", GONE],
  [undefined, "Unavailable YouTube video", GONE],
])("keeps what V1 knows of a video: %s", (tabTitle, title, description) => {
  const { data } = buildUnavailableVideoPagePayload({
    payload: { data: { type: "youtube", created_at: 1 } },
    source: { url, title: tabTitle, description: "About the video" },
    error: new YoutubeVideoUnavailableError({
      videoId: "dQw4w9WgXcQ",
      reason: "private",
    }),
  });
  expect(data).toMatchObject({ type: "web", url, title, description });
});
