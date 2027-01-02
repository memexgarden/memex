# Stand-in for YouTube

Our own small copy of how YouTube works, without anything from YouTube. The
browsers of the extension tests get it for each address of `youtube.com`, so
the tests open the normal addresses and need no other step. It exists because
the real site asks for cookies, refuses to play to computers in data centers
and allows no copies of its pages.

- `/watch?v=<id>`: a video that plays, the player controls, the title and the
  suggested videos. K plays and pauses, and a digit jumps.
- `/shorts/<id>`: a Short with its buttons.
- `/results`: search results. The first video opens without a page load.

`videos.ts` lists the videos. A new video needs one line there. An unknown
address gives a 404 and a line in the log. The two clips are test pictures
from `ffmpeg` (`testsrc2`).

`page.js` changes videos as the real site does: the address at once, the player
next, then `yt-navigate-finish`, and the title and the ID of the video last. The
delays were measured on the real site.

A test checks that the pages have each element of
`common/src/features/social-media/utils/youtube-page-elements.ts`. The
[live check](../../../../docs/agents/e2e-testing.md#live-youtube-check) checks
the same list on the real YouTube. When YouTube changes, update the list and the
stand-in together. `E2E_LIVE_YOUTUBE=1` opens the real site.
