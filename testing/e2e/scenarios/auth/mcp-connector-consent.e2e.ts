import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  type ConnectorListener,
  registerConnectorClient,
  serviceRows,
  signIn,
  startConnectorListener,
  test,
} from "../../fixtures.ts";
import { denyNextCopyCommand } from "../../fixtures-clipboard.ts";
import { ConnectorConsentPageObject } from "../../page-objects/connector-consent-page-object.ts";
import { SignInPageObject } from "../../page-objects/sign-in-page-object.ts";

const CONNECTOR_NAME = "Claude";

interface ConsentRow {
  client_id: string;
  user_id: string;
}

/** The one callback the connector's listener received. */
async function callback(listener: ConnectorListener): Promise<URL> {
  await expect.poll(() => listener.received.length).toBe(1);
  return listener.received[0]!;
}

describe("an MCP connector asks for access", () => {
  test("approving sends an authorization code back to the connector", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const listener = await startConnectorListener();
    try {
      const connector = await registerConnectorClient(
        CONNECTOR_NAME,
        listener.redirectUri,
      );
      await signIn(app, browser, account);
      const consent = new ConnectorConsentPageObject(app, screen);
      await consent.open(connector.authorizeAddress);
      await expect(consent.approveButton).toBeEnabled();

      await evidence.capture("permission", consent.page);
      await consent.approveButton.click();

      const returned = await callback(listener);
      expect(returned.pathname).toBe("/callback");
      expect(returned.searchParams.get("state")).toBe(connector.state);
      expect(returned.searchParams.get("code")).toBeTruthy();
      expect(returned.searchParams.get("error")).toBeNull();
      await expect(consent.connectionLink).toBeVisible();
      const link = new URL(await consent.connectionLink.inputValue());
      expect(link.origin).toBe(new URL(listener.redirectUri).origin);
      expect(link.pathname + link.search).toBe(
        returned.pathname + returned.search,
      );
      await evidence.capture("check-app", consent.page, {
        measure: {
          heading: consent.resultHeading,
          link: consent.connectionLink,
          copy: consent.copyButton,
        },
      });
      const consents = await serviceRows<ConsentRow>("mcp_oauth_consents", {
        client_id: `eq.${connector.clientId}`,
      });
      expect(consents.map((row) => row.user_id)).toEqual([account.id]);
      const codes = await serviceRows<ConsentRow>(
        "mcp_oauth_authorization_codes",
        {
          client_id: `eq.${connector.clientId}`,
          select: "client_id,user_id",
        },
      );
      expect(codes.map((row) => row.user_id)).toEqual([account.id]);
    } finally {
      await listener.close();
    }
  });

  test("a connector without a listener can finish with the copied link", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const listener = await startConnectorListener();
    await listener.close();
    const connector = await registerConnectorClient(
      "T3 Code",
      listener.redirectUri,
    );
    await signIn(app, browser, account);
    const consent = new ConnectorConsentPageObject(app, screen);
    await consent.open(connector.authorizeAddress);
    await expect(consent.approveButton).toBeEnabled();
    await evidence.capture("before-approval", consent.page);

    await consent.approveButton.press("Enter");

    await expect(consent.copyButton).toBeVisible();
    await expect(
      consent.text(/Copy this link and paste it where/),
    ).toBeVisible();
    await expect(consent.resultHeading).toBeFocused();
    await evidence.capture("manual", consent.page, {
      measure: {
        heading: consent.resultHeading,
        link: consent.connectionLink,
        copy: consent.copyButton,
      },
    });
    await consent.copyButton.hover();
    await evidence.capture("copy-hover", consent.page);
    await browser.keyboard.press("Tab");
    await expect(consent.connectionLink).toBeFocused();
    await browser.keyboard.press("Tab");
    await expect(consent.copyButton).toBeFocused();
    await evidence.capture("copy-focus", consent.page);
    await denyNextCopyCommand(browser);
    await browser.keyboard.press("Enter");
    const manualCopy = consent.text(/Select the link and copy it manually/);
    await expect(manualCopy).toBeVisible();
    await expect(consent.connectionLink).toBeVisible();
    await expect(consent.copyButton).toBeFocused();
    await evidence.capture("copy-blocked", consent.page);
    await browser.keyboard.press("Enter");
    await expect(manualCopy).toBeHidden();
    await expect(consent.text("Copied!")).toBeVisible();
    await evidence.capture("copied", consent.page);
    const copied = await browser.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(await consent.connectionLink.inputValue());
    const link = new URL(copied);
    expect(link.origin + link.pathname).toBe(connector.redirectUri);
    expect(link.searchParams.get("state")).toBe(connector.state);
    expect(link.searchParams.get("code")).toBeTruthy();
    const codes = await serviceRows<ConsentRow>(
      "mcp_oauth_authorization_codes",
      {
        client_id: `eq.${connector.clientId}`,
        select: "client_id,user_id",
      },
    );
    expect(codes.map((row) => row.user_id)).toEqual([account.id]);
  });

  test("cancel denies the connector and stores no consent", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    let sendReply!: () => void;
    const reply = new Promise<void>((resolve) => {
      sendReply = resolve;
    });
    const listener = await startConnectorListener(reply);
    try {
      const connector = await registerConnectorClient(
        CONNECTOR_NAME,
        listener.redirectUri,
      );
      await signIn(app, browser, account);
      const consent = new ConnectorConsentPageObject(app, screen);
      await consent.open(connector.authorizeAddress);
      await expect(consent.approveButton).toBeEnabled();

      await consent.cancelButton.press("Enter");

      const returned = await callback(listener);
      expect(returned.searchParams.get("error")).toBe("access_denied");
      expect(returned.searchParams.get("state")).toBe(connector.state);
      expect(returned.searchParams.get("code")).toBeNull();
      await expect(consent.text("Connection canceled")).toBeVisible();
      await expect(consent.text("You can close this tab.")).toBeHidden();
      await expect(consent.text("Notifying the app…")).toBeVisible();
      await expect(consent.connectionLink).toBeHidden();
      await evidence.capture("cancel-pending", consent.page);

      sendReply();
      await expect(consent.text("You can close this tab.")).toBeVisible();
      await expect(consent.connectionLink).toBeHidden();
      await expect(consent.resultHeading).toBeFocused();
      await evidence.capture("canceled", consent.page, {
        measure: { heading: consent.resultHeading },
      });
      expect(
        await serviceRows("mcp_oauth_consents", {
          client_id: `eq.${connector.clientId}`,
        }),
      ).toEqual([]);
      expect(
        await serviceRows("mcp_oauth_authorization_codes", {
          client_id: `eq.${connector.clientId}`,
          select: "client_id",
        }),
      ).toEqual([]);
    } finally {
      sendReply();
      await listener.close();
    }
  });

  test("cancel without a listener explains that the app may still be waiting", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const listener = await startConnectorListener();
    await listener.close();
    const connector = await registerConnectorClient(
      CONNECTOR_NAME,
      listener.redirectUri,
    );
    await signIn(app, browser, account);
    const consent = new ConnectorConsentPageObject(app, screen);
    await consent.open(connector.authorizeAddress);
    await expect(consent.approveButton).toBeEnabled();

    await consent.cancelButton.click();

    await expect(consent.text("Connection canceled")).toBeVisible();
    await expect(consent.text(/The app may still be waiting/)).toBeVisible();
    await expect(consent.connectionLink).toBeHidden();
    await evidence.capture("cancel-offline", consent.page);
    expect(
      await serviceRows("mcp_oauth_consents", {
        client_id: `eq.${connector.clientId}`,
      }),
    ).toEqual([]);
  });

  test("a signed-out person signs in first, then approves", async ({
    app,
    browser,
    evidence,
    screen,
    accounts,
  }) => {
    const account = await accounts.create();
    const listener = await startConnectorListener();
    try {
      const connector = await registerConnectorClient(
        CONNECTOR_NAME,
        listener.redirectUri,
      );
      const consent = new ConnectorConsentPageObject(app, screen);
      const signInPage = new SignInPageObject(app, screen);
      await consent.open(connector.authorizeAddress);
      await expect(signInPage.continueWithEmailButton).toBeVisible();
      const link = new URL(await browser.url());
      link.searchParams.set("oauthClientName", "Untrusted URL label");
      await consent.open(link.pathname + link.search);
      await expect(signInPage.continueWithEmailButton).toBeVisible();
      const requester = consent.text(
        new RegExp(
          `^The app calls itself ${connector.name}[.] Memex hasn’t verified its identity[.]`,
        ),
      );
      await expect(requester).toBeVisible();
      await expect(consent.text("An app requests MCP access")).toBeVisible();
      await evidence.capture("connector-sign-in", signInPage.heading, {
        layout: true,
      });
      await expect(consent.text(/Untrusted URL label/)).toBeHidden();
      await expect(
        consent.text(/These buttons sign you in to Memex/),
      ).toBeVisible();
      await expect(consent.approveButton).toBeHidden();
      await signInPage.openEmailLogIn();

      await evidence.capture("connector-email", signInPage.emailField, {
        layout: true,
      });
      await signInPage.signIn(account);

      await expect(consent.approveButton).toBeEnabled();
      await expect(requester).toBeVisible();
      expect(listener.received).toEqual([]);
      expect(
        await serviceRows("mcp_oauth_consents", {
          client_id: `eq.${connector.clientId}`,
        }),
      ).toEqual([]);
      await consent.approveButton.click();
      const returned = await callback(listener);
      expect(returned.searchParams.get("code")).toBeTruthy();
      const consents = await serviceRows<ConsentRow>("mcp_oauth_consents", {
        client_id: `eq.${connector.clientId}`,
      });
      expect(consents.map((row) => row.user_id)).toEqual([account.id]);
    } finally {
      await listener.close();
    }
  });

  test("an unknown connector is refused", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const account = await accounts.create();
    const listener = await startConnectorListener();
    try {
      const connector = await registerConnectorClient(
        CONNECTOR_NAME,
        listener.redirectUri,
      );
      await signIn(app, browser, account);
      const consent = new ConnectorConsentPageObject(app, screen);

      // A client id nobody registered.
      await consent.open(
        connector.authorizeAddress.replace(
          connector.clientId,
          "memex_unregistered",
        ),
      );

      await expect(consent.text("Unknown connector client")).toBeVisible();
      await expect(consent.approveButton).toBeHidden();
      expect(listener.received).toEqual([]);
    } finally {
      await listener.close();
    }
  });
});
