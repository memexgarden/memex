// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";
import { OAuthRelayService } from "../services/oauth-relay-service";
import {
  getOAuthAuthorizeRouteState,
  OAuthConnectorConsent,
} from "./oauth-connector-consent";
import {
  buildValidAuthorizeSearch,
  useHostedRuntimeConfig as configureHostedTests,
} from "./test-oauth-connector-consent";

configureHostedTests();
afterEach(cleanup);

it.each([true, false])(
  "distinguishes the app's registered name from its identity (signInOnly %s)",
  async (signInOnly) => {
    const route = getOAuthAuthorizeRouteState(
      buildValidAuthorizeSearch({ oauthClientName: "Untrusted URL label" }),
    );
    if (route.type !== "active") throw new Error("Expected an MCP request");
    const client = { client_name: "Claude Code" };
    renderInApp(
      <ThemeProvider theme="light">
        <OAuthConnectorConsent
          context={
            {
              bgModules: { auth: {}, errorHandling: {} },
              services: { icons: { getIconURL: () => "/memex.svg" } },
            } as never
          }
          config={route.config}
          oauthRelayService={
            new OAuthRelayService({
              fetch: async () => Response.json(client),
            })
          }
          signInOnly={signInOnly}
        />
      </ThemeProvider>,
    );

    const notice = await screen.findByText(
      /Memex hasn’t verified its identity/,
    );
    expect(notice.textContent).toContain(
      `The app calls itself ${client.client_name}.`,
    );
    expect(screen.queryByText(/Untrusted URL label/)).toBeNull();
  },
);
