// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UsageDataSection } from "./usage-data-section";

const scrollIntoView = vi.fn<Element["scrollIntoView"]>();

describe("UsageDataSection", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    cleanup();
    scrollIntoView.mockClear();
  });

  test.each([
    ["/privacy#usage", 1],
    ["/privacy", 0],
  ])("%s scrolls to the section %i times", (address, times) => {
    window.history.replaceState(null, "", address);
    render(<UsageDataSection />);
    expect(scrollIntoView).toHaveBeenCalledTimes(times);
  });
});
