import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_HIGHLIGHT_COLORS } from "@app/common/features/users/types";
import {
  clearDocument,
  holdActions,
  mouseUp,
  selectText,
} from "./test-highlighting-tooltip";
import { setupTooltipApp } from "./test-tooltip-app";

function mountTooltipSurface(
  tooltip: Awaited<ReturnType<typeof setupTooltipApp>>["tooltip"],
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  tooltip.setTooltipContainerRef(container);
  return container;
}

afterEach(() => {
  clearDocument();
  vi.restoreAllMocks();
});

it("keeps non-default color in the closing snapshot when deleting a clicked highlight", async () => {
  const app = await setupTooltipApp();
  const { tooltip, globalLogic, storedIds } = app;
  mountTooltipSurface(tooltip);

  const { selectorId } = await app.highlight("Selected words");
  await tooltip.handleHighlightClick({ contentId: selectorId });
  await tooltip.selectColor(2);
  await vi.waitFor(() =>
    expect(
      (globalLogic.state.contentEntities[selectorId] as { color?: number })
        ?.color,
    ).toBe(2),
  );
  await tooltip.handleHighlightClick({ contentId: selectorId });
  await vi.waitFor(() =>
    expect(tooltip.state.tooltipFloatingStyles.position).toBe("fixed"),
  );

  await tooltip.deleteHighlight();

  expect(tooltip.state.isOpen).toBe(false);
  expect(tooltip.state.closingTooltip).toMatchObject({
    kind: "highlight",
    color: DEFAULT_HIGHLIGHT_COLORS["2"].value,
    canDelete: true,
    loadError: null,
  });
  expect(globalLogic.state.contentEntities[selectorId]).toBeUndefined();
  await expect.poll(storedIds).toEqual([]);
}, 30_000);

it("keeps drawing kind and color in the closing snapshot when deleting a drawing selector", async () => {
  const app = await setupTooltipApp();
  const { tooltip, globalLogic, sql, firstUser, storedIds } = app;
  mountTooltipSurface(tooltip);
  const { selectorId } = await app.highlight("Drawing words");
  await sql.query(
    `update public.content_entities
     set metadata = metadata || jsonb_build_object('selector_type', 'drawing', 'color', 3)
     where id = $1`,
    [selectorId],
  );
  await sql.query(
    `update public.user_content_entities
     set highlight_color = 3
     where user_id = $1 and content_id = $2`,
    [firstUser.id, selectorId],
  );
  globalLogic.addContentEntitiesToCache([
    {
      ...globalLogic.state.contentEntities[selectorId],
      selector_type: "drawing",
      color: 3,
    } as never,
  ]);

  await tooltip.handleHighlightClick({ contentId: selectorId });
  await vi.waitFor(() =>
    expect(tooltip.state.tooltipFloatingStyles.position).toBe("fixed"),
  );

  await tooltip.deleteHighlight();

  expect(tooltip.state.isOpen).toBe(false);
  expect(tooltip.state.closingTooltip).toMatchObject({
    kind: "drawing",
    color: DEFAULT_HIGHLIGHT_COLORS["3"].value,
    canDelete: true,
    loadError: null,
  });
  expect(globalLogic.state.contentEntities[selectorId]).toBeUndefined();
  await expect.poll(storedIds).toEqual([]);
}, 30_000);

it("keeps toolsError in the closing snapshot and skips enter replay once shown", async () => {
  const app = await setupTooltipApp();
  const actions = holdActions();
  const tooltip = await app.openTooltip();
  mountTooltipSurface(tooltip);

  selectText("Selected words");
  mouseUp();
  await vi.waitFor(() =>
    expect(tooltip.state.tooltipFloatingStyles.position).toBe("fixed"),
  );
  expect(tooltip.state.skipToolbarEnterAnimation).toBe(false);
  tooltip.handleToolbarEnterFinished();
  expect(tooltip.state.skipToolbarEnterAnimation).toBe(true);

  tooltip.pressToolbarAction("highlight", { shiftKey: false });
  actions.fail();
  await vi.waitFor(() => expect(tooltip.state.toolsError).not.toBeNull());
  const errorMessage = tooltip.state.toolsError;

  tooltip.dismissTooltip();
  expect(tooltip.state.isOpen).toBe(false);
  expect(tooltip.state.closingTooltip).toMatchObject({
    kind: "text",
    loadError: errorMessage,
  });

  actions.finish();
}, 30_000);
