import { Input } from "@/features/core/ui/coss/input";
import { focusElementWithoutScroll } from "@/features/core/utils/focus-element-without-scroll";
import type { ReactElement } from "react";
import {
  GlassButton,
  GlassGroup,
} from "@/features/core/ui/project-registry/overlay-button/glass";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "@/features/icons/ui";
import type {
  MobileInPageUiLogic,
  MobileInPageUiLogicState,
} from "./mobile-in-page-ui-logic";

export function MobileSearchBar({
  logic,
  state,
  children,
}: {
  logic: MobileInPageUiLogic;
  state: MobileInPageUiLogicState;
  children: ReactElement;
}) {
  const page = state.pageSearch;
  if (page) {
    return (
      <GlassGroup variant="search" className="min-w-0 flex-1">
        <Input
          nativeInput
          unstyled
          // The bar is fixed in view. A scroll to the field moves the page under
          // it, and iOS can then lose the next tap on the bar.
          ref={focusElementWithoutScroll}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label="Search this page"
          placeholder="Search this page"
          className="min-w-0 flex-1"
          value={page.query}
          onChange={(event) => logic.setPageQuery(event.currentTarget.value)}
          onKeyDown={logic.handlePageSearchKey}
        />
        <span
          role="status"
          aria-label="Match count"
          className="mx-1 shrink-0 text-sm tabular-nums text-muted-foreground"
        >
          {page.current} of {page.total}
        </span>
        <GlassButton
          size="search-icon"
          aria-label="Previous match"
          disabled={!page.total}
          onClick={() => logic.moveToMatch(-1)}
        >
          <ChevronUpIcon />
        </GlassButton>
        <GlassButton
          size="search-icon"
          aria-label="Next match"
          disabled={!page.total}
          onClick={() => logic.moveToMatch(1)}
        >
          <ChevronDownIcon />
        </GlassButton>
        <GlassButton
          size="search-icon"
          aria-label="Clear search"
          onClick={logic.clearPageSearch}
        >
          <XIcon />
        </GlassButton>
      </GlassGroup>
    );
  }
  return children;
}
