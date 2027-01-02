export const PLAYBACK_TIME_SEGMENTS = ["hours", "minutes", "seconds"] as const;
type PlaybackTimeSegment = (typeof PLAYBACK_TIME_SEGMENTS)[number];
export type PlaybackTimeParts = Record<PlaybackTimeSegment, string>;

const padTimeSegment = (value: number) => String(value).padStart(2, "0");

export function getPlaybackTimeParts(seconds: number): PlaybackTimeParts {
  const total = Number.isFinite(seconds) ? Math.floor(seconds + 0.000001) : 0;
  return {
    hours: padTimeSegment(Math.floor(total / 3600)),
    minutes: padTimeSegment(Math.floor((total % 3600) / 60)),
    seconds: padTimeSegment(total % 60),
  };
}

export function formatVideoTimestampForDuration(
  seconds: number,
  duration: number,
): string {
  const parts = getPlaybackTimeParts(seconds);
  return duration >= 3600
    ? `${parts.hours}:${parts.minutes}:${parts.seconds}`
    : `${parts.minutes}:${parts.seconds}`;
}
