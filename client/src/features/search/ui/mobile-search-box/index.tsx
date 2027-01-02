import type { ReactNode, Ref } from "react";
import type { LibrarySearchMode } from "@app/common/features/search/types";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/features/core/ui/components/responsive-menu";
import {
  GlassGroup,
  GlassButton,
} from "@/features/core/ui/project-registry/overlay-button/glass";
import { GlassSelectButton } from "@/features/core/ui/project-registry/overlay-button/glass-select-button";
import {
  askLibraryOption,
  librarySearchOptions,
  pageSearchOption,
} from "./search-mode-options";

type MobileSearchBoxProps = {
  portalContainer: HTMLElement | ShadowRoot;
  disabled?: boolean;
  collapsed?: boolean;
  sheetRef?: Ref<HTMLDivElement>;
  /** Builds the closed sheet ahead of the first tap and keeps it. */
  keepsSheetMounted?: boolean;
} & (
  | {
      context: "dashboard";
      mode: LibrarySearchMode;
      children: ReactNode;
      desktop?: { controls: ReactNode; importing: boolean };
      onSelect: (mode: LibrarySearchMode | "ask") => void;
    }
  | {
      context: "reader";
      /** Without it the reader searches only its page and shows no menu. */
      canSearchLibrary: boolean;
      mode: LibrarySearchMode | "page";
      onOpenSearch: () => void;
      onSelect: (mode: LibrarySearchMode | "page") => void;
    }
);

const readerOptions = [pageSearchOption, ...librarySearchOptions];

function OptionLabel({
  option,
}: {
  option: (typeof readerOptions)[number] | typeof askLibraryOption;
}) {
  return (
    <span className="flex flex-1 items-start gap-4">
      <span className="flex h-lh items-center">
        <option.icon />
      </span>
      <span className="flex min-w-0 flex-col">
        <span>{option.menuLabel}</span>
        <span className="text-muted-foreground text-sm sm:text-xs">
          {option.description}
        </span>
      </span>
    </span>
  );
}

export function MobileSearchBox({
  portalContainer,
  sheetRef,
  keepsSheetMounted,
  ...props
}: MobileSearchBoxProps) {
  const desktop = props.context === "dashboard" ? props.desktop : undefined;
  const options =
    props.context === "reader"
      ? (props.canSearchLibrary ? readerOptions : [pageSearchOption]).map(
          (option) => ({
            ...option,
            select: () => props.onSelect(option.value),
          }),
        )
      : librarySearchOptions.map((option) => ({
          ...option,
          select: () => props.onSelect(option.value),
        }));
  const mode =
    options.find((option) => option.value === props.mode) ??
    librarySearchOptions[0];
  return (
    <GlassGroup
      aria-label="Search"
      variant={desktop ? "plain" : "search"}
      className={
        desktop
          ? desktop.importing
            ? "w-full min-w-0 ms-2"
            : "w-full min-w-0"
          : "w-full min-w-0 flex-1"
      }
    >
      {props.context === "dashboard" ? (
        props.children
      ) : (
        <GlassButton size="search" onClick={props.onOpenSearch}>
          Search
        </GlassButton>
      )}
      {desktop
        ? desktop.controls
        : !props.collapsed &&
          options.length > 1 && (
            <Menu isMobile keepSheetMounted={keepsSheetMounted}>
              <MenuTrigger
                aria-label="Search mode"
                aria-description={mode.label}
                disabled={props.disabled}
                render={
                  <GlassSelectButton className="h-auto w-fit min-w-0 shrink-0 self-stretch" />
                }
              >
                <span className="flex select-none items-center gap-2 text-sm">
                  {props.context === "dashboard" && (
                    <mode.icon className="size-5" />
                  )}
                  {mode.label}
                </span>
              </MenuTrigger>
              <MenuPopup
                ref={sheetRef}
                aria-label="Search mode"
                portalContainer={portalContainer}
              >
                <MenuRadioGroup value={props.mode}>
                  {options.map((option) => (
                    <MenuRadioItem
                      key={option.value}
                      value={option.value}
                      aria-label={option.menuLabel}
                      data-pressed={
                        option.value === props.mode ? "" : undefined
                      }
                      closeOnClick
                      onClick={option.select}
                    >
                      <OptionLabel option={option} />
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                {props.context === "dashboard" && (
                  <MenuItem
                    aria-label={askLibraryOption.menuLabel}
                    onClick={() => props.onSelect("ask")}
                  >
                    <OptionLabel option={askLibraryOption} />
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
          )}
    </GlassGroup>
  );
}
