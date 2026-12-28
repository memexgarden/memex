import { decodeHTML } from "@app/common/features/core/utils/html-utils";
import type { TweetContentEntity } from "@app/common/features/page-interactions/types";
import { getTweetBody } from "@app/common/features/core/utils/social-media/twitter-media";

export const getTweetDisplayText = (entity: TweetContentEntity): string =>
  decodeHTML(getTweetBody(entity.text ?? "", entity.links)).trim();

export const estimateTweetTextLineCount = (text: string): number =>
  text
    .split(/\n+/)
    .reduce(
      (lineCount, line) =>
        lineCount + Math.max(1, Math.ceil(line.trim().length / 56)),
      0,
    );
