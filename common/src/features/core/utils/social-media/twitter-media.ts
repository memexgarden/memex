import type {
  ImageMediaEntry,
  TweetContentEntity,
  TweetLink,
  TweetYoutubeMediaEntry,
  VideoMediaEntry,
} from "@app/common/features/page-interactions/types";
import type {
  LegacyImageAnalysis,
  LegacyTwitterMediaShape,
} from "@app/common/features/twitter/types";
import {
  extractTwitterBroadcastUrls,
  getTwitterBroadcastId,
} from "./twitter-broadcasts";
import {
  buildLegacyTwitterImageMediaEntries,
  buildLegacyTwitterVideoMediaEntries,
  getTwitterMediaKey,
  isNonEmptyString,
  isTwitterTranscriptMap,
  normalizeTwitterImageAnalysis,
  normalizeTwitterMediaFromArray,
} from "./twitter-media-normalizers";

export function normalizeTwitterMediaEntries(
  value: LegacyTwitterMediaShape | unknown,
): TweetContentEntity["media"] {
  if (Array.isArray(value)) {
    return normalizeTwitterMediaFromArray(value, {});
  }

  const shape =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as LegacyTwitterMediaShape)
      : {};
  const legacyImageAnalysis = normalizeTwitterImageAnalysis(
    shape.image_analysis,
  );

  const combinedMedia = [
    ...normalizeTwitterMediaFromArray(shape.media, legacyImageAnalysis),
    ...buildLegacyTwitterImageMediaEntries(shape.images, legacyImageAnalysis),
    ...buildLegacyTwitterVideoMediaEntries(shape.videos),
  ];

  // Broadcast cards are links rather than attached media in X's tweet payload.
  for (const url of extractTwitterBroadcastUrls(shape.text)) {
    if (
      !combinedMedia.some(
        (entry) =>
          entry.type === "video" &&
          getTwitterBroadcastId(entry.original_url) ===
            getTwitterBroadcastId(url),
      )
    ) {
      combinedMedia.push({ type: "video", original_url: url });
    }
  }

  const dedupedMedia: TweetContentEntity["media"] = [];
  const seenKeys = new Set<string>();

  for (const entry of combinedMedia) {
    const key = getTwitterMediaKey(entry);
    if (key && seenKeys.has(key)) {
      continue;
    }
    if (key) {
      seenKeys.add(key);
    }
    dedupedMedia.push(entry);
  }

  return dedupedMedia;
}

export function extractTwitterImageMediaEntries(
  value: LegacyTwitterMediaShape | unknown,
): ImageMediaEntry[] {
  return normalizeTwitterMediaEntries(value).filter(
    (entry): entry is ImageMediaEntry => entry.type === "image",
  );
}

export function extractTwitterVideoThumbnailEntries(
  value: LegacyTwitterMediaShape | unknown,
): ImageMediaEntry[] {
  return normalizeTwitterMediaEntries(value)
    .flatMap((entry) =>
      entry.type === "video" && entry.thumbnail ? [entry.thumbnail] : [],
    )
    .filter((entry): entry is ImageMediaEntry => entry != null);
}

export function extractTwitterVideoMediaEntries(
  value: LegacyTwitterMediaShape | unknown,
): VideoMediaEntry[] {
  return normalizeTwitterMediaEntries(value).filter(
    (entry): entry is VideoMediaEntry => entry.type === "video",
  );
}

export function extractTwitterYoutubeMediaEntries(
  value: LegacyTwitterMediaShape | unknown,
): TweetYoutubeMediaEntry[] {
  return normalizeTwitterMediaEntries(value).filter(
    (entry): entry is TweetYoutubeMediaEntry => entry.type === "youtube",
  );
}

export function hasResolvedTwitterVideoTranscript(
  value: Pick<VideoMediaEntry, "transcript"> | unknown,
): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return isTwitterTranscriptMap(
    (value as Pick<VideoMediaEntry, "transcript">).transcript,
  );
}

export function extractTwitterImageAnalysisMap(
  value: LegacyTwitterMediaShape | unknown,
): LegacyImageAnalysis {
  const imageEntries = [
    ...extractTwitterImageMediaEntries(value),
    ...extractTwitterVideoThumbnailEntries(value),
  ];
  const descriptionsByKey: LegacyImageAnalysis = {};

  for (const entry of imageEntries) {
    if (!isNonEmptyString(entry.description)) {
      continue;
    }

    const key = entry.asset_id ?? entry.original_url;
    if (!key) {
      continue;
    }

    descriptionsByKey[key] = {
      description: entry.description.trim(),
    };
  }

  return descriptionsByKey;
}

function preservesOrdinaryLinks(
  ordinaryLinks: TweetLink[],
  token: string,
  prefix: string,
) {
  // A regular link can share either spelling with the attachment. Reserve
  // one occurrence for it unless the caption already contains that link.
  const shared = ordinaryLinks.filter(
    (link) => link.short_url === token || link.expanded_url === token,
  );
  if (!shared.length) return true;
  const earlier = new Map<string, number>();
  let word = "";
  for (const char of prefix) {
    if (char.trim()) word += char;
    else if (word) {
      earlier.set(word, (earlier.get(word) ?? 0) + 1);
      word = "";
    }
  }
  return shared.every((link) => {
    const other = link.short_url === token ? link.expanded_url : link.short_url;
    const key = earlier.get(other) ? other : token;
    const count = earlier.get(key) ?? 0;
    if (!count) return false;
    earlier.set(key, count - 1);
    return true;
  });
}

export function getTweetBody(text: string, links?: TweetLink[]): string {
  if (!Array.isArray(links) || !links.length) return text;
  return separateTweetAttachments(text, links).text;
}

export function separateTweetAttachments(text: string, links: TweetLink[]) {
  const removed = new Set<TweetLink>();

  let characters: string[] | undefined;
  const trailingAttachments: TweetLink[] = [];
  const ordinaryLinks: TweetLink[] = [];
  for (const link of links) {
    if (link.removed_from_text) continue;
    const { kind, media_key, short_url, expanded_url, start, end } = link;
    const isAttachment = kind === "media" || (kind == null && !!media_key);
    if (!isAttachment) {
      ordinaryLinks.push(link);
      continue;
    }
    if (!text.includes(short_url) && !text.includes(expanded_url)) continue;

    // X counts code points, even when a character takes two UTF-16 units.
    if (start != null && end != null && start >= 0 && end > start) {
      characters ??= Array.from(text);
      const token = characters.slice(start, end).join("");
      if (
        end <= characters.length &&
        (token === short_url || token === expanded_url)
      ) {
        removed.add(link);
        characters.fill("", start, end);
        continue;
      }
    }

    // Providers can expand links before delivery, invalidating the offsets.
    trailingAttachments.push(link);
  }

  if (!characters && !trailingAttachments.length) return { text, links };
  let body = (characters ? characters.join("") : text).trimEnd();
  while (trailingAttachments.length && body) {
    let start = body.length;
    while (start > 0 && body[start - 1].trim()) start--;
    const token = body.slice(start);

    const index = trailingAttachments.findIndex(
      (link) => link.short_url === token || link.expanded_url === token,
    );
    if (index < 0) break;
    if (!preservesOrdinaryLinks(ordinaryLinks, token, body.slice(0, start)))
      break;
    removed.add(trailingAttachments[index]);
    trailingAttachments.splice(index, 1);
    body = body.slice(0, start).trimEnd();
  }
  if (!removed.size) return { text, links };
  return {
    text: body,
    links: links.map((link) =>
      removed.has(link) ? { ...link, removed_from_text: true as const } : link,
    ),
  };
}
