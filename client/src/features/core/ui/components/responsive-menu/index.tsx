import type * as React from "react";
import {
  createContext,
  useContext,
  useId,
  useImperativeHandle,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import * as Coss from "@/features/core/ui/coss/menu";
import {
  DrawerMenuGroup,
  DrawerMenuGroupLabel,
  DrawerMenuSeparator,
} from "@/features/core/ui/coss/drawer";
import { Button } from "@/features/core/ui/coss/button";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { MobileSheetButton } from "@/features/mobile-bottom-sheet/ui/sheet-button";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { ResponsivePopupLogic } from "./logic";
import {
  dataAttributes,
  desktopPortalContainer,
  reportSurface,
  ResponsiveActionSheet,
  type ResponsiveSurfaceProps,
  useMenuIsMobile,
} from "./surface";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "@/features/icons/ui";

const { MenuPrimitive: Primitive } = Coss;

type MenuProps<Payload> = Coss.MenuPrimitive.Root.Props<Payload> & {
  isMobile?: boolean;
  /**
   * On phones: keeps the closed sheet mounted and hidden, so a tap opens it
   * without building it first. For a menu that people open often. It has no
   * effect on a menu that its owner opens with `open`.
   */
  keepSheetMounted?: boolean;
};

type MenuContextValue = {
  logic: ResponsivePopupLogic<Coss.MenuPrimitive.Root.ChangeEventDetails>;
  openProp: boolean | undefined;
  keepSheetMounted: boolean;
  close: () => void;
};

const MobileMenu = createContext<MenuContextValue | null>(null);
const MobileSubmenu = createContext<{
  id: string;
  parentId: string | null;
} | null>(null);

export function Menu<Payload>({
  isMobile,
  keepSheetMounted = false,
  ...props
}: MenuProps<Payload>) {
  const mobile = useMenuIsMobile(isMobile);
  return mobile ? (
    <MobileMenuRoot {...props} keepSheetMounted={keepSheetMounted} />
  ) : (
    <MobileMenu.Provider value={null}>
      <Coss.Menu {...props} />
    </MobileMenu.Provider>
  );
}

function MobileMenuRoot<Payload>({
  keepSheetMounted: requestsKeptSheet,
  ...props
}: Coss.MenuPrimitive.Root.Props<Payload> & { keepSheetMounted: boolean }) {
  const keepSheetMounted = requestsKeptSheet && props.open === undefined;
  const actions = useRef<Coss.MenuPrimitive.Root.Actions>(null);
  const { logic, state } = useLogic({
    LogicClass:
      ResponsivePopupLogic<Coss.MenuPrimitive.Root.ChangeEventDetails>,
    deps: {},
    inputs: {
      open: props.open,
      defaultOpen: props.defaultOpen,
      onOpenChange: props.onOpenChange,
      keepSheetMounted,
    },
  });
  useImperativeHandle(props.actionsRef, () => ({
    close: () => actions.current?.close(),
    unmount: () => actions.current?.unmount(),
  }));
  const open = props.open ?? state.open;
  return (
    <MobileMenu.Provider
      value={{
        logic,
        openProp: props.open,
        keepSheetMounted,
        close: () => {
          actions.current?.close();
          if (keepSheetMounted) logic.finishClose();
        },
      }}
    >
      <MobileSubmenu.Provider value={null}>
        <Coss.Menu
          {...props}
          modal={false}
          // The menu measures the page when it opens, so a kept sheet slides first.
          open={open && (!keepSheetMounted || state.hasSheetStarted)}
          actionsRef={actions}
          onOpenChange={logic.changeOpen}
        />
      </MobileSubmenu.Provider>
    </MobileMenu.Provider>
  );
}

export function MenuPopup({
  portalContainer,
  onSurfaceElementChange,
  ...props
}: React.ComponentProps<typeof Coss.MenuPopup> & ResponsiveSurfaceProps) {
  const mobile = useContext(MobileMenu);
  const container = portalContainer ?? props.portalProps?.container;
  if (!mobile) {
    return (
      <Coss.MenuPopup
        {...props}
        portalProps={{
          ...props.portalProps,
          container:
            desktopPortalContainer(portalContainer) ??
            props.portalProps?.container,
        }}
        ref={
          onSurfaceElementChange
            ? (element) =>
                reportSurface(element, props.ref, onSurfaceElementChange, false)
            : props.ref
        }
      />
    );
  }
  return (
    <MobileMenuPopup
      {...props}
      mobile={mobile}
      container={container}
      onSurfaceElementChange={onSurfaceElementChange}
    />
  );
}

function MobileMenuPopup({
  mobile,
  container,
  onSurfaceElementChange,
  ...props
}: React.ComponentProps<typeof Coss.MenuPopup> & {
  mobile: MenuContextValue;
  container:
    | React.ComponentProps<typeof Coss.MenuPortal>["container"]
    | ResponsiveSurfaceProps["portalContainer"];
  onSurfaceElementChange?: ResponsiveSurfaceProps["onSurfaceElementChange"];
}) {
  const state = useLogicState(mobile.logic);
  const sheetContent = useRef<HTMLDivElement>(null);
  const { keepSheetMounted } = mobile;
  const isOpen = mobile.openProp ?? state.open;
  if (!isOpen && !keepSheetMounted) return null;
  const { setSubmenuHost } = mobile.logic;
  const {
    children,
    ref,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    onMouseDown,
    onClick,
    onKeyDown,
    onKeyDownCapture,
    id,
    anchor,
  } = props;
  return (
    <ResponsiveActionSheet
      portalContainer={
        container != null && "current" in container
          ? container.current
          : container
      }
      ariaLabel={ariaLabel}
      isOpen={keepSheetMounted ? isOpen : undefined}
      keepMounted={keepSheetMounted}
      onClose={mobile.close}
    >
      <div ref={sheetContent} />
      <Primitive.Portal container={sheetContent} keepMounted={keepSheetMounted}>
        {/* Base UI keeps the positioner transparent until it has positioned against its anchor. */}
        <Primitive.Positioner
          anchor={anchor}
          className={
            keepSheetMounted
              ? "static! transform-none! opacity-100!"
              : "static! transform-none!"
          }
          // The kept sheet hides its content itself, after it slid out.
          {...(keepSheetMounted ? { hidden: false } : {})}
        >
          <Primitive.Popup
            {...dataAttributes(props)}
            id={id}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            onMouseDown={onMouseDown}
            onClick={onClick}
            onKeyDown={onKeyDown}
            onKeyDownCapture={onKeyDownCapture}
            finalFocus={false}
            ref={(element) =>
              reportSurface(element, ref, onSurfaceElementChange, true)
            }
          >
            <div className="flex flex-col gap-1" hidden={state.submenu != null}>
              {children}
            </div>
            <div ref={setSubmenuHost} hidden={state.submenu == null} />
          </Primitive.Popup>
        </Primitive.Positioner>
      </Primitive.Portal>
    </ResponsiveActionSheet>
  );
}

export function MenuItem({
  inset,
  variant,
  ...props
}: React.ComponentProps<typeof Coss.MenuItem>) {
  return useContext(MobileMenu) ? (
    <Primitive.Item
      {...props}
      nativeButton={props.nativeButton ?? props.render == null}
      render={
        props.render ?? (
          <MobileSheetButton
            variant={variant === "destructive" ? "destructive" : "ghost"}
          />
        )
      }
    />
  ) : (
    <Coss.MenuItem {...props} inset={inset} variant={variant} />
  );
}

/** An icon action beside a menu row. In the phone sheet, a row with its label. */
export function MenuIconItem({
  label,
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof Coss.MenuItem>,
  "render" | "className" | "inset" | "variant"
> & {
  label: string;
  className?: string;
}) {
  return useContext(MobileMenu) ? (
    <MenuItem {...props}>
      {children}
      {label}
    </MenuItem>
  ) : (
    // Beside the button, the popup would cover the row in a narrow sidebar.
    <LazyTooltip
      content={label}
      side="top"
      disableHoverablePopup
      render={
        <Primitive.Item
          {...props}
          nativeButton
          aria-label={label}
          render={
            <Button variant="ghost" size="icon-xs" className={className} />
          }
        />
      }
    >
      {children}
    </LazyTooltip>
  );
}

export function MenuLinkItem({
  inset,
  variant,
  ...props
}: React.ComponentProps<typeof Coss.MenuLinkItem>) {
  return useContext(MobileMenu) ? (
    <Primitive.LinkItem
      closeOnClick
      {...props}
      render={
        props.render ?? (
          <MobileSheetButton
            variant={variant === "destructive" ? "destructive" : "ghost"}
            render={<a href={props.href}>{props.children}</a>}
          />
        )
      }
    />
  ) : (
    <Coss.MenuLinkItem {...props} inset={inset} variant={variant} />
  );
}

export function MenuCheckboxItem({
  variant,
  children,
  ...props
}: React.ComponentProps<typeof Coss.MenuCheckboxItem>) {
  return useContext(MobileMenu) ? (
    <Primitive.CheckboxItem
      {...props}
      nativeButton={props.nativeButton ?? props.render == null}
      render={props.render ?? <MobileSheetButton />}
    >
      <span className="flex-1">{children}</span>
      <Primitive.CheckboxItemIndicator>
        <CheckIcon size={20} className="shrink-0" />
      </Primitive.CheckboxItemIndicator>
    </Primitive.CheckboxItem>
  ) : (
    <Coss.MenuCheckboxItem {...props} variant={variant}>
      {children}
    </Coss.MenuCheckboxItem>
  );
}

export function MenuRadioItem({
  children,
  icon,
  ...props
}: React.ComponentProps<typeof Coss.MenuRadioItem>) {
  return useContext(MobileMenu) ? (
    <Primitive.RadioItem
      {...props}
      nativeButton={props.nativeButton ?? props.render == null}
      render={props.render ?? <MobileSheetButton />}
    >
      {icon}
      <span className="flex-1">{children}</span>
      <Primitive.RadioItemIndicator>
        <CheckIcon size={20} className="shrink-0" />
      </Primitive.RadioItemIndicator>
    </Primitive.RadioItem>
  ) : (
    <Coss.MenuRadioItem {...props} icon={icon}>
      {children}
    </Coss.MenuRadioItem>
  );
}

/** Custom controls (for example icon segments) as a radio group: no list or row look. */
export const MenuRadioControlGroup = Primitive.RadioGroup;
export const MenuRadioControl = Primitive.RadioItem;

export function MenuGroup(props: React.ComponentProps<typeof Coss.MenuGroup>) {
  return useContext(MobileMenu) ? (
    <Primitive.Group
      {...props}
      render={props.render ?? <DrawerMenuGroup className="mt-2 first:mt-0" />}
    />
  ) : (
    <Coss.MenuGroup {...props} />
  );
}

export function MenuGroupLabel({
  inset,
  ...props
}: React.ComponentProps<typeof Coss.MenuGroupLabel>) {
  return useContext(MobileMenu) ? (
    // The rows of the sheet have a wider side padding than the stock label.
    <div className="px-2">
      <Primitive.GroupLabel
        {...props}
        render={props.render ?? <DrawerMenuGroupLabel />}
      />
    </div>
  ) : (
    <Coss.MenuGroupLabel {...props} inset={inset} />
  );
}

export function MenuSeparator(
  props: React.ComponentProps<typeof Coss.MenuSeparator>,
) {
  return useContext(MobileMenu) ? (
    <div className="px-2">
      <Primitive.Separator
        {...props}
        render={props.render ?? <DrawerMenuSeparator />}
      />
    </div>
  ) : (
    <Coss.MenuSeparator {...props} />
  );
}

export function MenuSub(props: React.ComponentProps<typeof Coss.MenuSub>) {
  const mobile = useContext(MobileMenu);
  const parent = useContext(MobileSubmenu);
  const id = useId();
  return mobile ? (
    <MobileSubmenu.Provider value={{ id, parentId: parent?.id ?? null }}>
      {props.children}
    </MobileSubmenu.Provider>
  ) : (
    <Coss.MenuSub {...props} />
  );
}

export function MenuSubTrigger({
  children,
  inset,
  delay,
  closeDelay,
  openOnHover,
  render,
  className,
  style,
  ...props
}: React.ComponentProps<typeof Coss.MenuSubTrigger>) {
  const mobile = useContext(MobileMenu);
  const sub = useContext(MobileSubmenu);
  if (mobile && sub) {
    return (
      <MobileMenuSubTrigger
        {...props}
        mobile={mobile}
        sub={sub}
        mobileRender={render}
        className={className}
        style={style}
      >
        {children}
      </MobileMenuSubTrigger>
    );
  }
  return (
    <Coss.MenuSubTrigger
      {...props}
      inset={inset}
      delay={delay}
      openOnHover={openOnHover}
      render={render}
      style={style}
      className={className}
      closeDelay={closeDelay}
    >
      {children}
    </Coss.MenuSubTrigger>
  );
}

export function MenuSubPopup({
  children,
  ...props
}: React.ComponentProps<typeof Coss.MenuSubPopup>) {
  const mobile = useContext(MobileMenu);
  const sub = useContext(MobileSubmenu);
  if (!mobile || !sub)
    return <Coss.MenuSubPopup {...props}>{children}</Coss.MenuSubPopup>;
  return (
    <MobileMenuSubPopup mobile={mobile} sub={sub}>
      {children}
    </MobileMenuSubPopup>
  );
}

function MobileMenuSubTrigger({
  mobile,
  sub,
  children,
  mobileRender,
  className,
  style,
  ...props
}: Omit<
  React.ComponentProps<typeof Coss.MenuSubTrigger>,
  "inset" | "delay" | "closeDelay" | "openOnHover" | "render"
> & {
  mobile: MenuContextValue;
  sub: { id: string; parentId: string | null };
  mobileRender: React.ComponentProps<typeof Coss.MenuSubTrigger>["render"];
}) {
  const state = useLogicState(mobile.logic);
  return (
    <Primitive.Item
      {...props}
      closeOnClick={false}
      nativeButton={props.nativeButton ?? mobileRender == null}
      render={
        typeof mobileRender === "function"
          ? (elementProps, itemState) =>
              mobileRender(elementProps, {
                ...itemState,
                open: state.submenu === sub.id,
              })
          : (mobileRender ?? <MobileSheetButton />)
      }
      className={
        typeof className === "function"
          ? (itemState) =>
              className({
                ...itemState,
                open: state.submenu === sub.id,
              })
          : className
      }
      style={
        typeof style === "function"
          ? (itemState) =>
              style({
                ...itemState,
                open: state.submenu === sub.id,
              })
          : style
      }
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) mobile.logic.showSubmenu(sub.id);
      }}
    >
      {/* The row button sets the side margins of its icons, so the label takes the space. */}
      <span className="flex flex-1 items-center gap-3">{children}</span>
      <ChevronRightIcon />
    </Primitive.Item>
  );
}

function MobileMenuSubPopup({
  mobile,
  sub,
  children,
}: {
  mobile: MenuContextValue;
  sub: { id: string; parentId: string | null };
  children: React.ReactNode;
}) {
  const state = useLogicState(mobile.logic);
  if (state.submenuHost == null) return null;
  return createPortal(
    <div className="flex flex-col gap-1" hidden={state.submenu !== sub.id}>
      <Primitive.Item
        closeOnClick={false}
        nativeButton
        render={<MobileSheetButton />}
        onClick={() => mobile.logic.showSubmenu(sub.parentId)}
      >
        <ChevronLeftIcon size={20} className="shrink-0" />
        Back
      </Primitive.Item>
      {children}
    </div>,
    state.submenuHost,
  );
}

export {
  MenuCreateHandle,
  MenuRadioGroup,
  MenuShortcut,
  MenuTrigger,
} from "@/features/core/ui/coss/menu";
