import { expect, test } from "vitest";
import { toSafeEvent } from "./event-privacy";

const SECRET = "Sekret";
const isKnownEvent = (name: string) => name === "item_saved";

test("sends only listed properties, with cleaned values", () => {
  const safe = toSafeEvent(
    {
      event: "$autocapture",
      properties: {
        token: "project",
        distinct_id: "code",
        $browser: "Chrome",
        $current_url: `https://memex.garden/read/https://${SECRET}.example?q=${SECRET}`,
        $referrer: `https://www.google.com/search?q=${SECRET}`,
        title: SECRET,
        $title: SECRET,
        $el_text: SECRET,
        $elements: [{ $el_text: SECRET, attr__title: SECRET }],
        $elements_chain: `button:text="${SECRET}"`,
        $external_click_url: `https://${SECRET}.example`,
        $timezone: "Europe/Berlin",
        control: "Save",
        new_property: SECRET,
      },
      $set: { email: SECRET },
      $set_once: { $initial_current_url: SECRET },
    },
    { isKnownEvent },
  );
  expect(safe).toEqual({
    event: "$autocapture",
    properties: {
      $geoip_disable: true,
      token: "project",
      distinct_id: "code",
      $browser: "Chrome",
      $current_url: "https://memex.garden/read/:hidden",
      control: "Save",
    },
  });
});

test("a self-hosted server does not send its address", () => {
  const own = `https://memex.${SECRET}.example`;
  const safe = toSafeEvent(
    {
      event: "$pageview",
      properties: {
        $host: `memex.${SECRET}.example`,
        $current_url: `${own}/dashboard`,
        $pathname: "/dashboard",
        server: "self-hosted",
        $snapshot_data: [
          {
            type: 4,
            timestamp: 1,
            data: { href: `${own}/`, width: 1, height: 1 },
          },
        ],
      },
    },
    { isKnownEvent },
  );
  expect(safe?.properties).toMatchObject({
    $host: "self-hosted",
    $current_url: "https://self-hosted/dashboard",
    $pathname: "/dashboard",
    server: "self-hosted",
    $snapshot_data: [{ data: { href: "https://self-hosted/" } }],
  });
  expect(JSON.stringify(safe)).not.toContain(SECRET);
});

test("sends the campaign of a visit, never the one of a saved address", () => {
  const send = (address: string) =>
    toSafeEvent(
      {
        event: "$pageview",
        properties: { $current_url: address, utm_campaign: SECRET },
      },
      { isKnownEvent },
    )?.properties;
  expect(send("https://memex.garden/?utm_campaign=launch")).toMatchObject({
    $current_url: "https://memex.garden/?utm_campaign=launch",
    utm_campaign: "launch",
  });
  // The library can keep the campaign of an earlier page.
  expect(send("https://memex.garden/dashboard")).toEqual({
    $geoip_disable: true,
    $current_url: "https://memex.garden/dashboard",
  });
  expect(
    send(`https://memex.garden/read/https://a.example/?utm_campaign=${SECRET}`),
  ).toEqual({
    $geoip_disable: true,
    $current_url: "https://memex.garden/read/:hidden",
  });
});

test("drops events that Memex does not list", () => {
  const properties = { token: "project" };
  expect(
    toSafeEvent({ event: "$exception", properties }, { isKnownEvent }),
  ).toBeNull();
  expect(
    toSafeEvent({ event: "$$heatmap", properties }, { isKnownEvent }),
  ).toBeNull();
  expect(
    toSafeEvent({ event: "item_saved", properties }, { isKnownEvent }),
  ).not.toBeNull();
});

test("replaces a value that is not a plain word or a figure", () => {
  const safe = toSafeEvent(
    {
      event: "item_saved",
      properties: {
        content_type: `https://${SECRET}.example`,
        result_count: SECRET,
        duration_ms: 12,
      },
    },
    { isKnownEvent },
  );
  expect(safe?.properties).toEqual({ $geoip_disable: true, duration_ms: 12 });
});

test("sends the browser name only when visitors have no stored ID", () => {
  const send = (cookieless: boolean) =>
    toSafeEvent(
      {
        event: "$pageview",
        properties: {
          $cookieless_mode: cookieless,
          $raw_user_agent: "Browser",
        },
      },
      { isKnownEvent },
    )?.properties.$raw_user_agent;
  expect(send(true)).toBe("Browser");
  expect(send(false)).toBeUndefined();
});
