// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { Effect } from "effect";
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import { installExtension } from "../utils/test-installed-extension";
import { ExtensionConnectCard } from "./extension-connect-card";
import { WebInstanceSelection } from "./web-instance-selection";

beforeEach(() => {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL("http://localhost:4100/auth");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

it("goes from the sign-in card to another server", async () => {
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  renderInApp(<WebInstanceSelection />);
  expect(screen.getByRole("button", { name: "Use Memex Cloud" })).toBeTruthy();
  click("Self-hosted?");
  const input = screen.getByLabelText("Self-hosted server address");
  expect(document.activeElement).toBe(input);

  fireEvent.change(input, { target: { value: "http://memex.example.com" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByText(
    "The address of a Memex server must start with https://.",
  );
  expect(assign).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "http://localhost:4200" } });
  fireEvent.submit(input.closest("form")!);
  expect(assign).toHaveBeenCalledExactlyOnceWith("http://localhost:4200/auth");
});

it.each([false, true])(
  "restores focus after denial unless the person moved it (moved: %s)",
  async (movedFocus) => {
    const connectAnswer = Promise.withResolvers<object>();
    installExtension({ connect: connectAnswer.promise });
    const onContinue = vi.fn();
    const context = {
      services: {
        icons: { getIconURL: () => "logo.svg" },
        extensionPairing: { createCode: () => Effect.never },
      },
      bgModules: { errorHandling: { events: { emitDetached: vi.fn() } } },
      globalLogic: { clearWebsiteAuthentication: vi.fn() },
    };
    renderInApp(
      <ExtUIContext.Provider value={context as never}>
        <a href="/help">Help</a>
        <ExtensionConnectCard
          AuthPanel={(panel: {
            title: string;
            description: string | null;
            children: ReactNode;
          }) => (
            <section aria-label={panel.title}>
              {panel.description}
              {panel.children}
            </section>
          )}
          auth={{} as never}
          email="person@example.com"
          initialError="The first try failed"
          onContinue={onContinue}
          onSignedOut={vi.fn()}
        />
      </ExtUIContext.Provider>,
    );
    expect(
      screen.getByRole("region", { name: "Connect browser extension" })
        .textContent,
    ).toContain("person@example.com");
    expect(screen.getByRole("alert").textContent).toBe("The first try failed");

    const retry = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    click("Try again");
    const continueButton = screen.getByRole("button", {
      name: "Continue without connecting",
    }) as HTMLButtonElement;
    await waitFor(() => expect(continueButton.disabled).toBe(true));
    fireEvent.click(continueButton);
    expect(onContinue).not.toHaveBeenCalled();

    // Happy DOM won't blur a disabled button. Model the two browser focus states.
    const help = screen.getByRole("link", { name: "Help" });
    help.focus();
    if (!movedFocus) help.blur();
    expect(document.activeElement).toBe(movedFocus ? help : document.body);
    connectAnswer.resolve({ status: "denied" });
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("was denied"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(continueButton.disabled).toBe(false);
    expect(document.activeElement).toBe(
      movedFocus
        ? help
        : screen.getByRole("button", { name: "Connect extension" }),
    );
    expect(onContinue).not.toHaveBeenCalled();
    click("Continue without connecting");
    expect(onContinue).toHaveBeenCalledOnce();
  },
);
