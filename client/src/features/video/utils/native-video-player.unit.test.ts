// @vitest-environment happy-dom
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, expect, it } from "vitest";
import { NativeVideoPlayer } from "./native-video-player";

const setAddress = (url: string) =>
  (window as typeof window & { happyDOM: DetachedWindowAPI }).happyDOM.setURL(
    url,
  );

afterEach(() => {
  document.body.innerHTML = "";
  setAddress("about:blank");
});

it("does not name the earlier video while YouTube opens the next one", () => {
  const player = new NativeVideoPlayer(document.createElement("video"));
  document.title =
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film - YouTube";
  document.body.innerHTML = `<ytd-app><ytd-watch-metadata video-id="aqz-KE-bpKQ"><h1>Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film</h1></ytd-watch-metadata></ytd-app>`;
  setAddress("https://www.youtube.com/watch?v=aqz-KE-bpKQ");
  expect(player.getMetadata().title).toBe(
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
  );

  setAddress("https://www.youtube.com/watch?v=WhWc3b3KhnY");
  expect(player.getMetadata().title).toBe("");
});
