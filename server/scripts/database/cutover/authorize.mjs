// Both addresses belong to a superuser, and a swapped or stale one would change
// the wrong database. So each step names the databases that it changes, and the
// operator repeats their names.

const CHANGES = {
  check: [],
  copy: ["target"],
  "prepare-delta": ["target"],
  delta: ["target"],
  publish: ["source"],
  subscribe: ["target"],
  status: [],
  finalize: ["source", "target"],
  abort: ["source", "target"],
  "resume-jobs": ["target"],
};

export const steps = Object.keys(CHANGES);

/** Names a database without its login: db.example.com:5432/memex */
export function databaseLabel(url) {
  const { hostname, port, pathname } = new URL(url);
  return `${hostname}:${port || "5432"}${pathname.length > 1 ? pathname : "/postgres"}`;
}

/** The databases that the step may change. Throws without a confirmation. */
export function authorize({ step, apply, urls, confirmed }) {
  if (!apply) return [];
  const missing = CHANGES[step].filter(
    (side) => confirmed[side] !== databaseLabel(urls[side]),
  );
  if (missing.length)
    throw new Error(
      `${step} changes ${missing.length === 2 ? "both databases" : `the ${missing[0]} database`}. Check the address, then add:\n${missing
        .map((side) => `  --confirm-${side} ${databaseLabel(urls[side])}`)
        .join("\n")}`,
    );
  return CHANGES[step];
}
