import { describe, expect, it, vi } from "vitest";
import { LatexFormulaLogic } from "./latex-formula-logic";

const renderer = vi.hoisted(() => ({
  isLatexRendererReady: () => false,
  preloadLatexRenderer: vi.fn<() => Promise<void>>(),
  getRenderedLatex: vi.fn((): string | null => null),
  renderLatexToString: vi.fn((): string | null => null),
  subscribeToLatexRenderer: () => () => {},
}));

vi.mock("@/features/core/live/latex-renderer", () => ({
  createLatexRenderer: () => renderer,
}));

/** Starts a formula whose renderer load fails, after an optional cleanup. */
async function failRendererLoad({ closeFirst }: { closeFirst: boolean }) {
  const load = Promise.withResolvers<void>();
  renderer.preloadLatexRenderer.mockReturnValueOnce(load.promise);
  const emitDetached = vi.fn();
  const logic = new LatexFormulaLogic({
    bgModules: { errorHandling: { events: { emitDetached } } },
    options: {},
    initialInputs: { latex: "x^2", displayMode: false },
  } as never);
  await logic.initialize();
  if (closeFirst) await logic.cleanup();
  load.reject(new Error("KaTeX did not load"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await logic.cleanup();
  return emitDetached;
}

const createFormula = () =>
  new LatexFormulaLogic({
    bgModules: { errorHandling: { events: { emitDetached: vi.fn() } } },
    options: {},
    initialInputs: { latex: "x^2", displayMode: false },
  } as never);

describe("LatexFormulaLogic", () => {
  it("renders a new formula after it opens, not while it is created", async () => {
    renderer.renderLatexToString.mockClear().mockReturnValueOnce("<b>x</b>");
    renderer.preloadLatexRenderer.mockResolvedValueOnce();
    const logic = createFormula();
    expect(renderer.renderLatexToString).not.toHaveBeenCalled();
    expect(logic.state.html).toBeNull();

    await logic.initialize();

    expect(renderer.renderLatexToString).toHaveBeenCalled();
    await logic.cleanup();
  });

  it("shows a formula that was rendered before at once", async () => {
    renderer.renderLatexToString.mockClear();
    renderer.getRenderedLatex.mockReturnValueOnce("<b>x</b>");
    const logic = createFormula();
    expect(logic.state.html).toBe("<b>x</b>");

    await logic.initialize();

    expect(renderer.renderLatexToString).not.toHaveBeenCalled();
    await logic.cleanup();
  });

  it("reports a failed renderer load while the formula is shown", async () => {
    const emitDetached = await failRendererLoad({ closeFirst: false });

    expect(emitDetached).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "captureError",
        options: { context: "Load LaTeX renderer", errorClass: "red" },
      }),
    );
  });

  it("does not report a failed renderer load after cleanup", async () => {
    const emitDetached = await failRendererLoad({ closeFirst: true });

    expect(emitDetached).not.toHaveBeenCalled();
  });
});
