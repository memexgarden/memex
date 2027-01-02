// Our own pages. These are addresses for navigation, never provider replies.
export const siteCopies = {
  twitterProfile: "https://x.com/BecomingCritter",
  instagram: "https://www.instagram.com/p/DaOJhJIklSi/",
  instagramProfile: "https://www.instagram.com/chrisrburk/",
  facebook: "https://www.facebook.com/reel/10242191621270627/",
  facebookPost:
    "https://www.facebook.com/sam.rosen.56/posts/pfbid02znC2yHeD8WbfB3FMVKYELfaig6kxdyBeV5wsKT8SuQ7MZDs8evcPtoVgkzVVWieol",
  tiktok: "https://www.tiktok.com/@tjrobertson52/video/7603570874620382478",
  linkedin:
    "https://www.linkedin.com/feed/update/urn:li:share:7475148172114284544/",
  linkedinProfile: "https://www.linkedin.com/in/shawn-chauhan/",
  linkedinCompany: "https://www.linkedin.com/company/agentx-ai/",
  rumble:
    "https://rumble.com/v7kyjmi-south-africa-and-nigeria-usher-in-new-year-with-fireworks.html",
  rumbleChannel: "https://rumble.com/c/Reuters",
  chatgpt: "https://chatgpt.com/c/9a05de43-68ff-43f4-bfe1-628dbcaeff4c",
  claude: "https://claude.ai/chat/99ffbd43-4bdb-4560-ba71-b6bfa9e152de",
  pinterest: "https://www.pinterest.com/pin/850546460833254397/",
  audiobook: "https://www.audible.com/pd/Garden-Audiobook/B0BGARDEN1",
  substack: "https://garden-notebook.substack.com/p/a-window-box",
  substackPublication: "https://garden-notebook.substack.com/",
  youtubeChannel: "https://www.youtube.com/channel/UCCKpicnIwBP3VPxBAZWDeNA",
} as const;

export const copyDomains = [
  ...new Set(
    Object.values(siteCopies).map((address) =>
      new URL(address).hostname.replace(/^www\./, ""),
    ),
  ),
].filter((domain) => domain !== "youtube.com");

const video =
  '<video controls muted playsinline src="/stand-in/clip-19-seconds.webm"></video>';
const drawing =
  '<svg width="250" height="150" aria-label="A flower" role="img"><circle cx="100" cy="75" r="60" fill="#efa421"/><circle cx="100" cy="75" r="25" fill="#653920"/></svg>';
const story =
  "<p>We planted calendula beside the basil. A week later the first green shoots poked through the soil. A pencil mark on the box records the height of each new plant.</p>";
const conversation =
  '<div data-message-author-role="user" data-testid="user-message">What should we plant by the window?</div><div data-message-author-role="assistant" class="font-claude-message">' +
  story +
  "</div>";
const link = (href: string) => '<a href="' + href + '">Window garden</a>';
const company =
  "<header><h1>Window garden</h1><button>Follow</button></header>";
const pages: Record<keyof typeof siteCopies, string> = {
  twitterProfile: company + link("https://x.com/i/status/2089989746827407822"),
  instagram:
    "<article>" +
    link(siteCopies.instagram) +
    drawing +
    story +
    '<button aria-pressed="false"><svg aria-label="Save" width="20" height="24"><title>Save</title><path d="M2 1h16v22L10 16 2 23Z"/></svg></button></article>',
  instagramProfile: company + link(siteCopies.instagram),
  facebook:
    '<div role="article">' +
    video +
    '<div><button role="button" aria-label="Like" aria-pressed="false">Like</button><button role="button" aria-label="React">React</button></div><button role="button" aria-label="More options" onclick="document.querySelector(\'menu\').hidden=false">More options</button><menu hidden><div role="menuitem"><span>Save reel</span></div></menu></div>',
  facebookPost: '<div role="article">' + drawing + story + "</div>",
  tiktok:
    '<article data-e2e="recommend-list-item-container"><a data-e2e="video-author-avatar" href="/@tjrobertson52">Author</a>' +
    video +
    '<button data-more-menu-item-id="7603570874620382478">More</button><button data-e2e="like-icon" aria-pressed="false">Like</button><button data-e2e="favorite-icon" aria-label="Add to Favorites" aria-pressed="false">Save</button></article>',
  linkedin:
    '<article data-urn="urn:li:activity:7475148172953157632">' +
    link(siteCopies.linkedinProfile) +
    story +
    '<button aria-label="More actions" onclick="document.querySelector(\'menu\').hidden=false">More actions</button><menu hidden role="menu"><li role="menuitem">Save</li><li role="menuitem">Copy link to post</li></menu></article>',
  linkedinProfile: company + link(siteCopies.linkedin),
  linkedinCompany: company + link(siteCopies.linkedin),
  rumble: video + link(siteCopies.rumbleChannel),
  rumbleChannel: company + link(siteCopies.rumble),
  chatgpt:
    conversation + '<div id="prompt-textarea" contenteditable="true"></div>',
  claude:
    conversation + '<div class="ProseMirror" contenteditable="true"></div>',
  pinterest: '<div data-test-id="pin">' + drawing + story + "</div>",
  audiobook: "<h1>Window garden</h1><button>Sample</button>" + story,
  substack:
    '<article class="post"><h1 class="post-title">A window box</h1><div class="body markup">' +
    story +
    "<p>The first tray stayed on the sill above the radiator. At noon it dried out, and the seedlings leaned against the glass. On Saturday we moved the tray to a shelf where it gets morning light. I saved one row for a small experiment and gave it the same amount of water every evening.</p><p>After two weeks we counted the leaves and took a photograph. The plants by the wall had shorter stems and deeper green leaves. Next month we will repeat the experiment in a larger pot, with parsley in place of basil.</p>" +
    drawing +
    "</div></article>",
  substackPublication: company + link(siteCopies.substack),
  youtubeChannel:
    '<ytd-browse page-subtype="channels">' +
    company +
    link("/watch?v=eRsGyueVLvQ") +
    "</ytd-browse>",
};
export const linkedInActivity =
  "https://www.linkedin.com/feed/update/urn:li:activity:7475148172953157632/";
export function siteCopy(url: URL) {
  const activity = url.origin + url.pathname === linkedInActivity;

  const key = activity
    ? "linkedin"
    : (Object.keys(siteCopies) as (keyof typeof siteCopies)[]).find(
        (name) =>
          // X shows a profile for its name in any case.
          siteCopies[name].replace(/\/$/, "").toLowerCase() ===
          (url.origin + url.pathname).replace(/\/$/, "").toLowerCase(),
      );
  if (!key) return;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Window garden</title><link rel="canonical" href="${activity ? linkedInActivity : siteCopies[key]}"><style>body{font:18px system-ui;margin:5% auto;max-width:700px}video{display:block;width:400px}button,a{padding:12px}button[aria-pressed=true]{background:#cfeacf}</style></head><body><main>${pages[key]}</main><script>for(const el of document.querySelectorAll("[aria-pressed]"))el.onclick=()=>el.ariaPressed=String(el.ariaPressed!=="true")</script></body></html>`;
}
