import { siteCopies } from "../site-copies.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// Derived fixtures. The existing captures use their native provider envelopes.
import post from "../../../common/src/features/testing/instagram-post-DaOJhJIklSi.json";
import profile from "../../../common/src/features/testing/instagram-profile-chrisrburk.json";
import facebook from "../../../common/src/features/testing/facebook-post-10242191621270627.json";
import tiktok from "../../../server/src/features/tiktok/testing/post-detail-7603570874620382478.json";
import channel from "../../../server/src/features/youtube/testing/youtube-channel-about-UCCKpicnIwBP3VPxBAZWDeNA-response.json";

export function recordedSocialReply(path: string, query: URLSearchParams) {
  const target = query.get("url")?.replace(/\/$/, "");
  // Derived from the metadata of https://rumble.com/c/Reuters, 2027-01-01.
  if (path === "/v1/rumble/video" && target === siteCopies.rumble)
    return Response.json({
      item: {
        id: "v7kyjmi",
        url: target,
        title: "South Africa and Nigeria usher in New Year with fireworks",
        author: {
          display_name: "Reuters",
          profile_url: siteCopies.rumbleChannel,
        },
      },
    });
  if (
    path === "/v1/rumble/channel" &&
    target?.toLowerCase() === siteCopies.rumbleChannel.toLowerCase()
  )
    return Response.json({
      profile: {
        handle: "c/Reuters",
        profile_url: siteCopies.rumbleChannel,
        display_name: "Reuters",
      },
    });
  if (path.startsWith("/v1/linkedin/")) return linkedinReply(path, target);
  if (
    path === "/v1/instagram/get-post" &&
    query.get("url")?.includes("/DaOJhJIklSi")
  )
    return Response.json({ instagram: post });
  if (
    path === "/v1/instagram/profile" &&
    query.get("username") === "chrisrburk"
  )
    return Response.json({ instagram: profile });
  if (
    path === "/v1/facebook/post" &&
    [facebook.results.url, siteCopies.facebook].includes(
      query.get("post_url") ?? "",
    )
  )
    return Response.json({ facebook: facebook.results });
  if (
    path === "/v1/tiktok/post-detail" &&
    query.get("videoId") === "7603570874620382478"
  ) {
    const video = structuredClone(tiktok.itemInfo.itemStruct);
    const subtitles = video.video.subtitleInfos.find(
      (item) => item.LanguageCodeName === "eng-US",
    )!;
    subtitles.Url = "https://www.tiktok.com/stand-in/7603570874620382478.vtt";
    video.video.subtitleInfos = [subtitles];
    return Response.json({ tiktok: video });
  }
  if (
    path === "/v1/youtube/channels/details" &&
    query.get("channelId") === channel.channelId
  )
    return Response.json({ youtube: channel });
}

// Derive the post and author from the recorded JSON-LD and the company from its link.
function linkedinReply(path: string, target?: string) {
  const html = readFileSync(
    join(
      import.meta.dirname,
      "../../server/src/features/linkedIn/testing/linkedin-7475148172114284544-no-quote.html",
    ),
    "utf8",
  );
  const data = JSON.parse(
    html.match(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/,
    )![1]!,
  );
  const author = {
    "@type": data.author["@type"],
    name: data.author.name,
    url: data.author.url,
  };
  if (path === "/v1/linkedin/post" && target?.includes("7475148172114284544"))
    return Response.json({
      post: {
        external_id: `linkedIn:${data["@id"]}`,
        text: data.articleBody,
        url: siteCopies.linkedin,
        author,
      },
    });
  if (path === "/v1/linkedin/profile-html" && target === author.url)
    return Response.json({
      html:
        '<script type="application/ld+json">' +
        JSON.stringify(author) +
        "</script>",
    });
  if (
    path === "/v1/linkedin/company" &&
    target === siteCopies.linkedinCompany.slice(0, -1)
  ) {
    const name = html
      .match(/<a [^>]*company\/agentx-ai[^>]*>\s*([^<]+)/)?.[1]
      ?.trim();
    return Response.json({ company: { url: target, name } });
  }
}
