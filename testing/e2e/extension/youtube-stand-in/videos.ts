/** The videos of the stand-in. The IDs and titles are those of real videos. */
export interface StandInVideo {
  id: string;
  title: string;
  channel: string;
  /** The length of the clip that plays for it, not that of the real video. */
  seconds: 19 | 120;
}

const video = (
  id: string,
  title: string,
  channel: string,
  seconds: StandInVideo["seconds"] = 120,
): StandInVideo => ({ id, title, channel, seconds });

const SUGGESTED = [
  video("WhWc3b3KhnY", "Spring - Blender Open Movie", "Blender Studio"),
  video(
    "aqz-KE-bpKQ",
    "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film",
    "Blender",
  ),
  video("eRsGyueVLvQ", "Sintel - Open Movie by Blender Foundation", "Blender"),
];

const VIDEOS = [
  ...SUGGESTED,
  video("jNQXAC9IVRw", "Me at the zoo", "jawed", 19),
  // The test backend has these two in its seeded library, the first with its
  // transcript.
  video(
    "jM-b5-uD6jU",
    "How I Learned to Stop Worrying and Love Nuclear Waste",
    "Decouple Media",
  ),
  video(
    "B1WP3jgavbA",
    "Quantum Paradoxes: 5 Ways to Test the Multiverse | Maria Violaris",
    "Maria Violaris",
  ),
];

export const findVideo = (id: string | null) =>
  VIDEOS.find((entry) => entry.id === id);

export const suggestionsBeside = (id: string | null) =>
  SUGGESTED.filter((entry) => entry.id !== id);

const SHORTS: Record<string, string> = {
  qO_k1cFiMBM: "A Short that a test likes",
  "1Ja_fqUehHA": "A Short that a test likes after it turned Like on",
  "43mvpb1Ujpo": "A Short that the provider refuses",
};

export const findShortTitle = (id: string) => SHORTS[id];
