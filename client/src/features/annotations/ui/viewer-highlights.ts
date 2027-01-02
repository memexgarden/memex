import { Deferred, Effect } from "effect";
import type { HighlightElement } from "../utils/highlighter";
import type { HighlightAnchoringGlobalLogicPluginDependencies } from "./highlight-anchoring-types";

type Annotations =
  HighlightAnchoringGlobalLogicPluginDependencies["annotations"];
type RenderInput = Parameters<Annotations["renderHighlights"]>[0][number];
type Anchors = Map<string, HighlightElement[]>;

interface ViewerRender {
  isJump: boolean;
  done: Deferred.Deferred<void, unknown>;
}

/**
 * Renders highlights outside ordinary web pages. Renders of different
 * highlights can overlap. For one highlight the newest render wins.
 */
export class ViewerHighlights {
  /** The newest unfinished render of each highlight. */
  private readonly pending = new Map<string, ViewerRender>();

  clear(): void {
    this.pending.clear();
  }

  /** A jump can draw a highlight that a render of the whole page leaves out. */
  clearExceptJumps(): void {
    for (const [id, render] of this.pending) {
      if (!render.isJump) this.pending.delete(id);
    }
  }

  remove(id: string): void {
    this.pending.delete(id);
  }

  render({
    ids,
    inputs,
    isJump,
    annotations,
    findExisting,
    read,
    publish,
    signal,
  }: {
    /** Also has the highlights that must disappear, which have no input. */
    ids: string[];
    inputs: RenderInput[];
    isJump: boolean;
    annotations: Annotations;
    findExisting: (id: string) => HighlightElement[];
    read: () => Anchors;
    publish: (anchors: Anchors) => void;
    signal: AbortSignal;
  }): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const done = yield* Deferred.make<void, unknown>();
      const render: ViewerRender = { isJump, done };
      for (const id of ids) {
        const existing = findExisting(id);
        if (existing.length > 0) annotations.removeHighlights(existing);
        this.pending.set(id, render);
      }

      const newer = new Set<ViewerRender>();
      yield* Effect.onExit(
        Effect.gen({ self: this }, function* () {
          const rendered = yield* annotations.renderHighlights(inputs);
          const next = new Map(read());
          for (const id of ids) {
            const nodes = rendered.get(id);
            const latest = this.pending.get(id);
            if (signal.aborted || latest !== render) {
              // Cleanup, a removal or a newer render replaced this one.
              if (nodes?.length) annotations.removeHighlights(nodes);
              if (!signal.aborted && latest) newer.add(latest);
              continue;
            }
            next.delete(id);
            if (nodes) next.set(id, nodes);
          }
          if (!signal.aborted) publish(next);
        }),
        (exit) =>
          Effect.sync(() => {
            for (const id of ids) {
              if (this.pending.get(id) === render) this.pending.delete(id);
            }
          }).pipe(Effect.andThen(Deferred.done(done, exit))),
      );

      // The caller expects its highlights, so it waits for their newer render.
      yield* Effect.forEach(newer, (latest) => Deferred.await(latest.done), {
        concurrency: "unbounded",
        discard: true,
      });
    });
  }
}
