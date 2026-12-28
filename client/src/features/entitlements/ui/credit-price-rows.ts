import type { IconSource } from "@/features/icons/types";
import { isDurationPricedVideo } from "@app/common/features/core/utils/billing/content-save-prices";
import { USAGE_MICROS_PER_CREDIT } from "@app/common/features/usage-pricing/types";
import type { PriceRates } from "@app/common/features/core/utils/billing/billing-plan-catalog";
import { CONTENT_API_CONTENT_TYPES } from "@app/common/features/content-api/types";
import type { DisplayPrices } from "../types";
import { PERSISTED_CONTENT_ENTITY_TYPES } from "@app/common/features/content-entity-types/types";
import type { ContentType } from "@app/common/features/page-interactions/types";
import { formatCatalogPrice } from "@app/common/features/core/utils/billing/usage-balance";
import {
  AudioLinesIcon,
  BookOpenIcon,
  CommentIcon,
  FileTextIcon,
  GlobeIcon,
  HighlighterIcon,
  ImageIcon,
  MessagesSquareIcon,
  PlayIcon,
} from "@/features/icons/ui";

export interface CreditPriceItem {
  label: string;
  icon: IconSource;
  originalImage?: boolean;
  description?: string;
  /** 0 means free, null means the rate could not be read. */
  micros: number | null;
}

const contentCreditPriceLabels: Record<
  ContentType,
  Omit<CreditPriceItem, "micros">
> = {
  web: {
    label: "Websites",
    icon: GlobeIcon,
  },
  substack: {
    label: "Substack posts",
    icon: "substackLogo",
    originalImage: true,
  },
  substackPublication: {
    label: "Substack publications",
    icon: "substackLogo",
    originalImage: true,
  },
  chatgpt: {
    label: "ChatGPT chat",
    icon: "openAIicon",
  },
  claude: {
    label: "Claude chat",
    icon: "claude",
  },
  image: {
    label: "Images",
    icon: ImageIcon,
  },
  pdf: {
    label: "PDFs",
    icon: FileTextIcon,
  },
  twitter: {
    label: "X posts",
    icon: "xLogo",
  },
  twitterProfile: {
    label: "X profiles",
    icon: "xLogo",
  },
  youtube: {
    label: "YouTube videos",
    icon: "youtubeLogo",
    originalImage: true,
  },
  youtubeShorts: {
    label: "YouTube Shorts",
    icon: "youtubeLogo",
    originalImage: true,
  },
  youtubeChannel: {
    label: "YouTube channels",
    icon: "youtubeLogo",
    originalImage: true,
  },
  rumble: {
    label: "Rumble",
    icon: "rumbleLogo",
    originalImage: true,
  },
  rumbleChannel: { label: "Rumble channels", icon: PlayIcon },
  tiktok: {
    label: "TikTok",
    icon: "tiktokLogo",
    originalImage: true,
  },
  instagram: {
    label: "Instagram",
    icon: "instagramLogo",
    originalImage: true,
  },
  instagramProfile: {
    label: "Instagram profiles",
    icon: "instagramLogo",
    originalImage: true,
  },
  facebook: {
    label: "Facebook posts",
    icon: "facebook",
    originalImage: true,
  },
  linkedin: {
    label: "LinkedIn posts",
    icon: "linkedin",
    originalImage: true,
  },
  linkedinProfile: {
    label: "LinkedIn profiles",
    icon: "linkedin",
    originalImage: true,
  },
  linkedinCompany: {
    label: "LinkedIn companies",
    icon: "linkedin",
    originalImage: true,
  },
  pinterest: {
    label: "Pinterest pins",
    icon: "pinterest",
    originalImage: true,
  },
  reddit: {
    label: "Reddit posts",
    icon: "reddit",
    originalImage: true,
  },
  subreddit: { label: "Subreddits", icon: "reddit", originalImage: true },
  book: { label: "Books", icon: BookOpenIcon, originalImage: true },
  audiobook: { label: "Audiobooks", icon: BookOpenIcon, originalImage: true },
  annotation: { label: "Notes", icon: CommentIcon },
  selector: { label: "Highlights", icon: HighlighterIcon },
  transcribedMedia: {
    label: "Saved media transcripts",
    icon: AudioLinesIcon,
    description: "Transcription billed separately",
  },
  chatThread: {
    label: "Memex AI chats",
    icon: MessagesSquareIcon,
    description: "Saving is free; AI usage is billed separately",
  },
};

function hourlyMicros(prices?: DisplayPrices) {
  const rates = prices?.catalog?.rates.transcriptionCentsPerHour;
  return rates
    ? rates[prices?.selfHosted ? "selfHosted" : "hosted"] *
        USAGE_MICROS_PER_CREDIT
    : null;
}

export function getContentCreditPriceItem(
  type: ContentType,
  prices?: DisplayPrices,
): CreditPriceItem {
  const item = contentCreditPriceLabels[type];
  const rates = prices?.catalog?.rates;
  if (!rates) return { ...item, micros: null };
  if (isDurationPricedVideo(type))
    return {
      ...item,
      label: `${item.label} / hr (min. ${formatCatalogPrice(rates.videoMinimumMicros)} credits)`,
      micros: hourlyMicros(prices),
    };
  if (type === "pdf")
    return {
      ...item,
      label: `PDFs, per ${rates.pdfPages} pages`,
      micros: prices?.selfHosted ? 0 : rates.pdfBlockMicros,
    };
  const ownKey = type === "twitter" || type === "twitterProfile";
  return {
    ...item,
    ...(ownKey
      ? {
          description: `${formatCatalogPrice(prices?.selfHosted ? 0 : rates.ownKeyMicros)} credits with your own X API key`,
        }
      : {}),
    micros: prices?.selfHosted
      ? (prices.contentFetchMicros[type] ??
        (CONTENT_API_CONTENT_TYPES.some((item) => item === type) ? null : 0))
      : (rates.saveMicros[type] ?? 0),
  };
}

function transcriptionItems(
  prices?: DisplayPrices,
  speaker = false,
): CreditPriceItem[] {
  const micros = hourlyMicros(prices);
  const premium = prices?.catalog?.rates.premiumCentsPerHour;
  return [
    { label: "Transcription, per hour", icon: AudioLinesIcon, micros },
    ...(speaker
      ? [
          {
            label: "Transcription with speaker ID, per hour",
            icon: AudioLinesIcon,
            micros,
          },
        ]
      : []),
    {
      label: "Premium transcription, per hour",
      icon: AudioLinesIcon,
      micros: premium == null ? null : premium * USAGE_MICROS_PER_CREDIT,
    },
  ];
}

export const getBillingCreditPriceItems = (
  prices?: DisplayPrices,
): readonly CreditPriceItem[] => [
  ...PERSISTED_CONTENT_ENTITY_TYPES.map((type) =>
    getContentCreditPriceItem(type, prices),
  ),
  ...transcriptionItems(prices, true),
];

const addCreditsContentTypes: readonly ContentType[] = [
  "chatgpt",
  "claude",
  "image",
  "pdf",
  "twitter",
  "twitterProfile",
  "youtube",
  "youtubeShorts",
  "rumble",
  "tiktok",
  "instagram",
  "facebook",
  "linkedin",
  "reddit",
];

export const getCreditPriceItems = (
  prices?: DisplayPrices,
): readonly CreditPriceItem[] => [
  getContentCreditPriceItem("web", prices),
  { ...getContentCreditPriceItem("substack", prices), label: "Substack" },
  ...addCreditsContentTypes.map((type) =>
    getContentCreditPriceItem(type, prices),
  ),
  ...transcriptionItems(prices),
  { label: "Notes and highlights", icon: HighlighterIcon, micros: 0 },
];

/** What the memex.garden credits of a self-hosted server pay for, per item that it fetches there, at the prices memex.garden publishes. */
export const getSelfHostedCreditPriceItems = ({
  contentFetchMicros,
}: DisplayPrices): readonly CreditPriceItem[] =>
  CONTENT_API_CONTENT_TYPES.flatMap((type) => {
    const micros = contentFetchMicros[type];
    return micros === undefined
      ? []
      : [{ ...contentCreditPriceLabels[type], micros }];
  });

export type WebsitePriceItem = Pick<
  CreditPriceItem,
  "label" | "icon" | "originalImage"
> & {
  iconOnly?: boolean;
  iconSize?: number;
};

export interface WebsitePriceRow {
  items: readonly WebsitePriceItem[];
  selfHostedItems?: WebsitePriceRow["items"];
  micros: number;
  selfHostedMicros: number;
  supportsOwnKey?: boolean;
  webSource?: boolean;
  onSavedPages?: boolean;
  caption?: string;
  perHour?: boolean;
}

export type WebsiteRates = Pick<
  PriceRates,
  | "saveMicros"
  | "contentFetchMicros"
  | "pdfPages"
  | "pdfBlockMicros"
  | "ownKeyMicros"
  | "transcriptionCentsPerHour"
>;

const webSources = [
  "substack",
  "youtube",
  "reddit",
  "linkedin",
  "facebook",
] as const;

export const getCreditPriceRows = (
  rates: WebsiteRates,
  selfHosted: boolean,
): readonly WebsitePriceRow[] => {
  const amounts = selfHosted ? rates.contentFetchMicros : rates.saveMicros;
  const splitYouTube =
    amounts.youtubeShorts != null && amounts.youtubeShorts !== amounts.youtube;
  const splitX =
    amounts.twitterProfile != null &&
    amounts.twitterProfile !== amounts.twitter;
  return [
    {
      items: [{ label: "Notes and highlights", icon: HighlighterIcon }],
      onSavedPages: true,
      micros: 0,
      selfHostedMicros: 0,
    },
    {
      webSource: true,
      items: [{ ...contentCreditPriceLabels.web, iconOnly: true }],
      caption: "Web",
      micros: rates.saveMicros.web!,
      selfHostedMicros: 0,
    },
    {
      items: [
        {
          ...contentCreditPriceLabels.pdf,
          label: `PDFs, per ${rates.pdfPages} pages`,
        },
      ],
      selfHostedItems: [{ ...contentCreditPriceLabels.pdf, label: "PDFs" }],
      micros: rates.pdfBlockMicros,
      selfHostedMicros: 0,
    },
    {
      items: [{ ...contentCreditPriceLabels.image, label: "Image" }],
      micros: rates.saveMicros.image!,
      selfHostedMicros: 0,
    },
    ...webSources
      .filter((type) => type !== "youtube" || !splitYouTube)
      .map((type) => ({
        webSource: true,
        items: [
          {
            ...contentCreditPriceLabels[type],
            label:
              type === "youtube"
                ? "YouTube & Shorts"
                : contentCreditPriceLabels[type].label,
            iconOnly: true,
            iconSize: type === "substack" ? 12 : 16,
          },
        ],
        micros: rates.saveMicros[type]!,
        selfHostedMicros: rates.contentFetchMicros[type] ?? 0,
      })),
    ...(splitYouTube
      ? (["youtube", "youtubeShorts"] as const).map((type) => ({
          items: [contentCreditPriceLabels[type]],
          micros: rates.saveMicros[type]!,
          selfHostedMicros: rates.contentFetchMicros[type]!,
        }))
      : []),
    ...(splitX
      ? (["twitter", "twitterProfile"] as const)
      : (["twitter"] as const)
    ).map((type) => ({
      items: [
        splitX
          ? contentCreditPriceLabels[type]
          : { ...contentCreditPriceLabels.twitter, label: "posts & profiles" },
      ],
      supportsOwnKey: true,
      micros: rates.saveMicros[type]!,
      selfHostedMicros: rates.contentFetchMicros[type]!,
    })),
    {
      items: [
        contentCreditPriceLabels.tiktok,
        contentCreditPriceLabels.instagram,
        { ...contentCreditPriceLabels.twitter, label: "X videos" },
        contentCreditPriceLabels.rumble,
        { ...contentCreditPriceLabels.reddit, label: "Reddit videos" },
        { ...contentCreditPriceLabels.facebook, label: "Facebook videos" },
        { ...contentCreditPriceLabels.linkedin, label: "LinkedIn videos" },
      ].map((item) => ({ ...item, iconOnly: true })),
      caption: "video transcription",
      perHour: true,
      micros: rates.transcriptionCentsPerHour.hosted * USAGE_MICROS_PER_CREDIT,
      selfHostedMicros:
        rates.transcriptionCentsPerHour.selfHosted * USAGE_MICROS_PER_CREDIT,
    },
  ];
};
