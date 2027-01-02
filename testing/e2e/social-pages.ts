import { siteCopy, copyDomains } from "./site-copies.ts";
// Original pages for signed-out visitors. The provider recordings stay separate.
export const socialDomains = [...copyDomains, "reddit.com"];

export function socialPage(url: URL) {
  const copy = siteCopy(url);
  if (copy) return copy;
  if (url.hostname === "www.reddit.com" || url.hostname === "reddit.com") {
    if (url.pathname === "/r/pkms/")
      return "<!doctype html><title>r/pkms</title><main><h1>r/pkms</h1><p>Show us your reading lists.</p></main>";
    if (url.pathname === "/r/Supplements/")
      return "<!doctype html><title>r/Supplements</title><main><h1>r/Supplements</h1><p>Show us your sources.</p></main>";
    if (
      !/^\/r\/Supplements\/comments\/1n7e3n9\/(?:largest_summary_of_supplements_for_depression\/)?$/i.test(
        url.pathname,
      )
    )
      return;
    const title =
      url.pathname.split("/")[5]?.replaceAll("_", " ") ||
      "largest summary of supplements for depression";
    return `<!doctype html><meta charset=utf-8><title>${title[0]!.toUpperCase() + title.slice(1)} : r/Supplements</title>
      <main><shreddit-post permalink="${url.pathname}">
      <h1 slot="title">A reading list for our group</h1>
      <p>We sorted the sources by topic. Which section needs more references?</p>
      <div slot="actionRow" data-testid="action-row"><button>Vote</button><button>Share</button></div>
      </shreddit-post></main>
      <script>customElements.define("shreddit-post",class extends HTMLElement{
        constructor(){super();this.attachShadow({mode:"open"}).innerHTML='<slot name="title"></slot><slot></slot><slot name="actionRow"></slot>'}
      })</script>`;
  }
  if (!["x.com", "www.x.com"].includes(url.hostname)) return;
  const post = /^\/(\w+)\/status\/(\d+)(?:\/(photo|video)\/1)?\/?$/.exec(
    url.pathname,
  );
  if (!post) return;
  const [, author, id, media] = post;
  const address = "/" + author + "/status/" + id;
  const video = id === "2003467669782032737" || id === "2033205282717741395";
  return `<!doctype html><meta charset=utf-8><title>Field notes on X</title>
    <style>body{font:18px system-ui;max-width:600px;margin:auto}article{padding:24px;border:1px solid #ddd}button{padding:12px}video{width:100%}</style>
    <main><article><a href="${address}"><time>Today</time></a>
      <p>Our first batch of sunflowers opened in the rain.</p>
      ${
        video
          ? `<div role="group" aria-label="Video"><video autoplay muted loop src="/stand-in/clip-19-seconds.webm"></video>
      <div><button aria-label="Pause"><svg width="16" height="16"><path d="M2 0h4v16H2zM10 0h4v16h-4z"/></svg></button></div></div>`
          : `<a href="${address}/photo/1" aria-label="View media"><svg width="280" height="180"><circle cx="120" cy="90" r="60" fill="gold"/><circle cx="120" cy="90" r="30" fill="brown"/></svg></a>`
      }
      <div data-engagement-action="bookmark"><button aria-pressed="false">Bookmark</button></div>
    </article></main>
    <script>
      ${media ? 'history.replaceState(null,"","' + address + '");' : ""}
      const bookmark=document.querySelector("[aria-pressed]");
      bookmark.onclick=()=>{bookmark.ariaPressed=String(bookmark.ariaPressed!=="true");bookmark.textContent=bookmark.ariaPressed==="true"?"Remove Bookmark":"Bookmark"};
      const player=document.querySelector("video");
      if(player) document.querySelector("button").onclick=event=>{
        if(player.paused) player.play(); else player.pause();
        event.currentTarget.ariaLabel=player.paused?"Play":"Pause";
      }
    </script>`;
}
