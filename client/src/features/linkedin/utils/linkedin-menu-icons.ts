import checkSvgMarkup from "@/files/icons/check.svg?raw";
import memexLogoSolidSvgMarkup from "@/files/icons/memexlogosolid.svg?raw";
import openSvgMarkup from "@/files/icons/open.svg?raw";
import type { LinkedInPageDeps } from "./linkedin-post-urls";
import { getMenuItemLabelElement } from "./linkedin-menu-items";

const LINKEDIN_MENU_ITEM_ICON_SIZE = "24";

const ICON_MARKUP = {
  memex: memexLogoSolidSvgMarkup,
  check: checkSvgMarkup,
  open: openSvgMarkup,
};

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export function setMenuItemIcon(
  deps: LinkedInPageDeps,
  menuItem: HTMLElement,
  icon: keyof typeof ICON_MARKUP = "memex",
): void {
  const copiedIconHost = getCopiedIconHost(menuItem);
  if (!copiedIconHost) {
    return;
  }

  const copiedIcon = ensureSvgIconHost(deps, copiedIconHost);
  copiedIcon.setAttribute("aria-hidden", "true");
  showIcon(deps, copiedIcon, icon);
}

function getCopiedIconHost(menuItem: HTMLElement): Element | null {
  const copiedSvg = menuItem.querySelector<SVGSVGElement>("svg");
  if (copiedSvg) {
    return copiedSvg;
  }

  const label = getMenuItemLabelElement(menuItem);
  const labelContainer = label?.parentElement;
  if (labelContainer?.previousElementSibling) {
    return labelContainer.previousElementSibling;
  }

  return menuItem.querySelector(
    '[aria-hidden="true"], [data-supported-dps], [data-token-id]',
  );
}

function ensureSvgIconHost(
  deps: LinkedInPageDeps,
  iconHost: Element,
): SVGSVGElement {
  if (iconHost instanceof SVGSVGElement) {
    stabilizeMenuItemIconHost(iconHost);
    return iconHost;
  }

  const svg = deps.document.createElementNS(
    SVG_NAMESPACE,
    "svg",
  ) as SVGSVGElement;

  Array.from(iconHost.attributes).forEach((attribute) => {
    if (attribute.name === "id") {
      return;
    }

    svg.setAttribute(attribute.name, attribute.value);
  });
  if (!svg.getAttribute("width")) {
    svg.setAttribute("width", "16");
  }
  if (!svg.getAttribute("height")) {
    svg.setAttribute("height", "16");
  }
  stabilizeMenuItemIconHost(svg);

  iconHost.replaceWith(svg);
  return svg;
}

function stabilizeMenuItemIconHost(svg: SVGSVGElement): void {
  const width = LINKEDIN_MENU_ITEM_ICON_SIZE;
  const height = LINKEDIN_MENU_ITEM_ICON_SIZE;

  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("data-supported-dps", `${width}x${height}`);
  svg.style.display = "block";
  svg.style.width = toCssLength(width);
  svg.style.height = toCssLength(height);
  svg.style.flex = `0 0 ${toCssLength(width)}`;
  svg.style.minWidth = toCssLength(width);
}

function toCssLength(value: string): string {
  return /^\d+(\.\d+)?$/.test(value) ? `${value}px` : value;
}

function showIcon(
  deps: LinkedInPageDeps,
  copiedIcon: SVGSVGElement,
  icon: keyof typeof ICON_MARKUP,
): void {
  const iconSvg = new DOMParser()
    .parseFromString(ICON_MARKUP[icon], "image/svg+xml")
    .querySelector("svg");
  if (!iconSvg) {
    return;
  }

  const viewBox = iconSvg.getAttribute("viewBox");
  if (viewBox) {
    copiedIcon.setAttribute("viewBox", viewBox);
  }

  copiedIcon.replaceChildren(
    ...Array.from(iconSvg.childNodes, (node) =>
      deps.document.importNode(node, true),
    ),
  );
  setSvgToCurrentColor(copiedIcon);
}

function setSvgToCurrentColor(svg: SVGSVGElement): void {
  svg.setAttribute("fill", "currentColor");
  svg.querySelectorAll<SVGElement>("[fill]").forEach((element) => {
    if (element.getAttribute("fill")?.toLowerCase() !== "none") {
      element.setAttribute("fill", "currentColor");
    }
  });
  svg.querySelectorAll<SVGElement>("[stroke]").forEach((element) => {
    if (element.getAttribute("stroke")?.toLowerCase() !== "none") {
      element.setAttribute("stroke", "currentColor");
    }
  });
}
