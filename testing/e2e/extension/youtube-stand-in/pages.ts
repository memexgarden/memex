import { suggestionsBeside, type StandInVideo } from "./videos.ts";

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

const spokenLength = (seconds: number) =>
  seconds < 60 ? `${seconds} seconds` : `${seconds / 60} minutes`;

/** YouTube names the link of a video by its title and its length. */
export const suggestionLabel = ({ title, seconds }: StandInVideo) =>
  `${title} ${spokenLength(seconds)}`;

const player = (id: string, video: { seconds: number } | undefined) => `
<div id="${id}" class="html5-video-player" tabindex="-1">
  <video class="video-stream html5-main-video" autoplay muted playsinline${
    video ? ` src="/stand-in/clip-${video.seconds}-seconds.webm"` : ""
  }></video>
  <div class="ytp-chrome-bottom">
    <div class="ytp-progress-bar" tabindex="0" role="slider" aria-label="Seek slider" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="ytp-play-progress"></div></div>
    <div class="ytp-chrome-controls">
      <div class="ytp-left-controls"><button class="ytp-play-button ytp-button" aria-label="Play (k)">▶</button></div>
      <div class="ytp-right-controls"></div>
    </div>
  </div>
</div>`;

const suggestions = (videos: readonly StandInVideo[]) =>
  videos
    .map(
      (video) => `
<yt-lockup-view-model>
  <a href="/watch?v=${video.id}" aria-label="${escape(suggestionLabel(video))}">${escape(video.title)}</a>
  <span>${escape(video.channel)}</span>
</yt-lockup-view-model>`,
    )
    .join("");

/** The same nesting as YouTube, because the extension looks for these places. */
const watchFlexy = (video?: StandInVideo) => `
<ytd-watch-flexy${video ? ` video-id="${video.id}"` : ""}>
  <div id="columns">
    <div id="primary"><div id="primary-inner">
      <div id="player">${player("movie_player", video)}</div>
      <div id="below">
        <ytd-watch-metadata${video ? ` video-id="${video.id}"` : ""}>
          <div id="title"><h1><yt-formatted-string>${escape(video?.title ?? "")}</yt-formatted-string></h1></div>
          <div id="channel-name">${escape(video?.channel ?? "")}</div>
        </ytd-watch-metadata>
      </div>
    </div></div>
    <div id="secondary"><ytd-watch-next-secondary-results-renderer>${
      video ? suggestions(suggestionsBeside(video.id)) : ""
    }</ytd-watch-next-secondary-results-renderer></div>
  </div>
</ytd-watch-flexy>`;

const document = ({
  title,
  url,
  content,
}: {
  title: string;
  url: string;
  content: string;
}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escape(title)} - YouTube</title>
<link rel="canonical" href="${escape(url)}">
<meta name="title" content="${escape(title)}">
<meta property="og:site_name" content="YouTube">
<meta property="og:url" content="${escape(url)}">
<meta property="og:title" content="${escape(title)}">
<link rel="stylesheet" href="/stand-in/page.css">
<script src="/stand-in/page.js" defer></script>
</head>
<body><ytd-app><div id="content">
<ytd-masthead><a href="/">Stand-in for YouTube</a></ytd-masthead>
<ytd-page-manager id="page-manager">${content}</ytd-page-manager>
</div></ytd-app></body>
</html>`;

export const watchPage = (video: StandInVideo) =>
  document({
    title: video.title,
    url: `https://www.youtube.com/watch?v=${video.id}`,
    content: watchFlexy(video),
  });

export const searchPage = (query: string) =>
  document({
    title: query,
    url: "https://www.youtube.com/results",
    // YouTube makes the page of a video when the tab opens the first one.
    content: `<ytd-search>${suggestions(suggestionsBeside(null))}</ytd-search><template id="watch-page">${watchFlexy()}</template>`,
  });

export const shortPage = (id: string, title: string) =>
  document({
    title,
    url: `https://www.youtube.com/shorts/${id}`,
    content: `
<ytd-shorts><ytd-reel-video-renderer>
  ${player("shorts-player", { seconds: 19 })}
  <yt-reel-player-overlay-view-model><reel-action-bar-view-model>
    <like-button-view-model><toggle-button-view-model><button aria-label="like this video along with 173 other people" aria-pressed="false">Like</button></toggle-button-view-model></like-button-view-model>
    <dislike-button-view-model><toggle-button-view-model><button aria-label="Dislike this video" aria-pressed="false">Dislike</button></toggle-button-view-model></dislike-button-view-model>
    <button aria-label="Share">Share</button>
  </reel-action-bar-view-model></yt-reel-player-overlay-view-model>
  <div id="sign-in-prompt" hidden>Sign in to make your opinion count.</div>
</ytd-reel-video-renderer></ytd-shorts>`,
  });
