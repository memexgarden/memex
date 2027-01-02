// Runs in the page of the stand-in and changes videos as YouTube does.

// Measured on youtube.com on 2026-12-31: the address changes at once, the
// player after 0.1 to 0.4 s, the event comes after 0.6 s, and the title and
// the texts follow after 0.6 to 1.2 s.
const PLAYER_MS = 150;
const FINISH_MS = 550;
const TEXTS_MS = 1_000;

const find = (selector) => document.querySelector(selector);
const emit = (name) =>
  document.dispatchEvent(new CustomEvent(name, { bubbles: true }));

function connectPlayer(player) {
  const video = player.querySelector("video");
  const slider = player.querySelector(".ytp-progress-bar");
  const button = player.querySelector(".ytp-play-button");
  const toggle = () => (video.paused ? video.play() : video.pause());
  const show = () => {
    const seconds = Math.floor(video.currentTime);
    const length = Math.floor(video.duration || 0);
    slider.setAttribute("aria-valuenow", seconds);
    slider.setAttribute("aria-valuemax", length);
    slider.firstElementChild.style.width = `${length ? (video.currentTime / video.duration) * 100 : 0}%`;
    button.setAttribute("aria-label", video.paused ? "Play (k)" : "Pause (k)");
  };
  for (const name of [
    "timeupdate",
    "seeked",
    "play",
    "pause",
    "loadedmetadata",
    "emptied",
  ])
    video.addEventListener(name, show);
  show();
  button.addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  slider.addEventListener("click", ({ clientX }) => {
    const { left, width } = slider.getBoundingClientRect();
    video.currentTime = ((clientX - left) / width) * video.duration;
  });
}

// The keys of the player: K, and a digit for that tenth of the video.
document.addEventListener("keydown", (event) => {
  const { target, key } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented)
    return;
  if (target.isContentEditable || target.matches?.("input, textarea")) return;
  const video = find(".html5-video-player video");
  if (!video) return;
  if (key === "k") find(".ytp-play-button").click();
  else if (/^\d$/.test(key))
    video.currentTime = (Number(key) / 10) * video.duration;
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let navigation = 0;

/** Shows the video of the address, without a page load. */
async function showOpenVideo() {
  const current = (navigation += 1);
  const start = performance.now();
  const until = async (ms) => {
    await wait(start + ms - performance.now());
    return current === navigation;
  };
  const id = new URL(location.href).searchParams.get("v");
  const answer = fetch(`/stand-in/video?v=${id}`).then((response) =>
    response.json(),
  );
  const { title, channel, seconds, suggestions } = await answer;

  if (!(await until(PLAYER_MS))) return;
  const template = find("#watch-page");
  if (template) {
    template.replaceWith(template.content.cloneNode(true));
    find("ytd-search").remove();
    connectPlayer(find("#movie_player"));
  }
  const video = find("#movie_player video");
  video.src = `/stand-in/clip-${seconds}-seconds.webm`;

  if (!(await until(FINISH_MS))) return;
  find('link[rel="canonical"]').href = location.href;
  emit("yt-navigate-finish");

  if (!(await until(TEXTS_MS))) return;
  document.title = `${title} - YouTube`;
  find("ytd-watch-flexy").setAttribute("video-id", id);
  find("ytd-watch-metadata").setAttribute("video-id", id);
  find("ytd-watch-metadata h1 yt-formatted-string").textContent = title;
  find("#channel-name").textContent = channel;
  // No `innerHTML`, which YouTube's policy also refuses.
  const list = find("ytd-watch-next-secondary-results-renderer");
  list.replaceChildren(
    ...suggestions.map((suggestion) => {
      const item = document.createElement("yt-lockup-view-model");
      const link = document.createElement("a");
      link.href = `/watch?v=${suggestion.id}`;
      link.textContent = suggestion.title;
      link.setAttribute("aria-label", suggestion.label);
      item.append(link);
      return item;
    }),
  );
}

document.addEventListener("click", (event) => {
  const link = event.target.closest('a[href^="/watch?v="]');
  if (!link || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  emit("yt-navigate-start");
  history.pushState(null, "", link.href);
  void showOpenVideo();
});
window.addEventListener("popstate", () => {
  if (location.pathname === "/watch") void showOpenVideo();
  else location.reload();
});

// YouTube asks a visitor without an account to sign in, and counts no Like.
find("like-button-view-model button")?.addEventListener("click", () => {
  find("#sign-in-prompt").hidden = false;
});

for (const player of document.querySelectorAll(".html5-video-player"))
  connectPlayer(player);
