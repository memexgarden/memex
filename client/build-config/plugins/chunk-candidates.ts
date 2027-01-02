export interface BundleChunk {
  fileName: string;
  moduleIds: string[];
  facadeModuleId?: string | null;
  isEntry: boolean;
  imports: string[];
  dynamicImports: string[];
}

type CandidatePlan = Map<string, Set<string>>;

/** A chunk with the chunks that it loads, directly or through others. */
function reachChunks(
  chunks: Record<string, BundleChunk>,
  root: BundleChunk,
  followDynamic: boolean,
) {
  const seen = new Set<BundleChunk>([root]);
  for (const chunk of seen) {
    const names = followDynamic
      ? [...chunk.imports, ...chunk.dynamicImports]
      : chunk.imports;
    for (const name of names) {
      const next = chunks[name];
      if (next) {
        seen.add(next);
      }
    }
  }
  return seen;
}

function mergeCandidates(
  chunks: Iterable<BundleChunk>,
  own: Map<BundleChunk, Set<string>>,
) {
  const candidates = new Set<string>();
  for (const chunk of chunks) {
    for (const candidate of own.get(chunk)!) {
      candidates.add(candidate);
    }
  }
  return candidates;
}

function readEntries(
  chunks: Record<string, BundleChunk>,
  own: Map<BundleChunk, Set<string>>,
) {
  return Object.values(chunks)
    .filter((chunk) => chunk.isEntry)
    .map((root) => ({
      root,
      candidates: mergeCandidates(reachChunks(chunks, root, false), own),
      reachable: reachChunks(chunks, root, true),
    }));
}

/** Whether every entry that can load the chunk has loaded the candidate. */
function isInEveryEntry(
  entries: ReturnType<typeof readEntries>,
  chunk: BundleChunk,
) {
  const loaders = entries.filter(({ reachable }) => reachable.has(chunk));
  return (candidate: string) =>
    loaders.length > 0 &&
    loaders.every((loader) => loader.candidates.has(candidate));
}

/**
 * Returns utility candidates by chunk file name. Both entry chunks and other
 * chunks can supply candidates for a sheet.
 *
 * - An entry chunk: its own modules and its whole static import closure,
 *   because a page loads them together.
 * - Any other chunk: its own modules only, minus the candidates every entry
 *   that can reach it (statically or dynamically) has already loaded. An
 *   import then loads the sheets of the chunks it brings, and a candidate
 *   repeats only between non-entry chunks that share it.
 */
export function planDocumentCandidates(
  chunks: Record<string, BundleChunk>,
  getOwnCandidates: (chunk: BundleChunk) => Set<string>,
): CandidatePlan {
  const list = Object.values(chunks);
  const own = new Map(list.map((chunk) => [chunk, getOwnCandidates(chunk)]));
  const entries = readEntries(chunks, own);
  return new Map(
    list.map((chunk) => {
      const entry = entries.find(({ root }) => root === chunk);
      if (entry) {
        return [chunk.fileName, entry.candidates];
      }
      const isLoaded = isInEveryEntry(entries, chunk);
      return [
        chunk.fileName,
        new Set([...own.get(chunk)!].filter((name) => !isLoaded(name))),
      ];
    }),
  );
}

/**
 * The plan for sheets that a page merges in the order of the build. The place
 * of a rule does not depend on the chunk that brings it, so a chunk leaves out
 * what the chunks that it imports statically bring.
 */
export function planShadowRootCandidates(
  chunks: Record<string, BundleChunk>,
  getOwnCandidates: (chunk: BundleChunk) => Set<string>,
): CandidatePlan {
  const list = Object.values(chunks);
  const own = new Map(list.map((chunk) => [chunk, getOwnCandidates(chunk)]));
  const imported = new Map(
    list.map((chunk) => [chunk, reachChunks(chunks, chunk, false)]),
  );
  const entries = readEntries(chunks, own);
  return new Map(
    list.map((chunk, index) => {
      // Of chunks that import each other, the first one brings the rule.
      // Otherwise each would leave it to the other.
      const suppliers = [...imported.get(chunk)!].filter(
        (other) =>
          other !== chunk &&
          (!imported.get(other)!.has(chunk) || list.indexOf(other) < index),
      );
      const isImported = mergeCandidates(suppliers, own);
      // An entry leaves the rules of its own imports to them.
      const isLoaded = entries.some(({ root }) =>
        imported.get(root)!.has(chunk),
      )
        ? () => false
        : isInEveryEntry(entries, chunk);
      return [
        chunk.fileName,
        new Set(
          [...own.get(chunk)!].filter(
            (name) => !isImported.has(name) && !isLoaded(name),
          ),
        ),
      ];
    }),
  );
}
