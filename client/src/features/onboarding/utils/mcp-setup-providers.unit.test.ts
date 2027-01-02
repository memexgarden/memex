import { expect, it } from "vitest";
import { getMcpSetup } from "./mcp-setup-providers";

it.each([
  "http://localhost:8088",
  "https://localhost",
  "https://memex:8088",
  "https://memex.",
  "https://home.arpa",
  "https://memex.home.arpa.",
  "https://[::ffff:127.0.0.1]",
  "https://[::ffff:c0a8:114]",
  "https://[::ffff:10.0.0.1]",
  "https://[::ffff:172.31.255.255]",
  "https://[::ffff:100.64.0.1]",
  "https://127.0.0.1",
  "https://[::1]",
  "https://192.168.1.20",
  "https://[fd00::1]",
  "https://memex.local",
  "https://memex.internal",
  "https://100.64.0.1",
  "https://100.127.255.254",
])("offers a local OAuth client for %s", (origin) => {
  const url = `${origin}/api/mcp`;
  const { providers } = getMcpSetup(url);
  const oauth = providers.filter(({ authMode }) => authMode === "oauth");
  expect(oauth.map(({ label }) => label)).toEqual(["Claude Code"]);
  expect(oauth[0]?.command).toBe(
    `claude mcp add --transport http memex '${url}'`,
  );
  expect(providers.some(({ id }) => id === "mcp")).toBe(true);
});

it.each([
  "https://memex.garden",
  "https://home.arpa.example.org",
  "https://nothome.arpa",
  "https://[2606:4700:4700::1111]",
  "https://[::ffff:8.8.8.8]",
  "https://[::ffff:172.32.0.1]",
  "https://localhost.example.org",
  "https://100.63.0.1",
  "https://100.128.0.1",
])("keeps cloud connectors for %s", (origin) => {
  const { providers } = getMcpSetup(`${origin}/api/mcp`);
  expect(providers.map(({ id }) => id)).toEqual(
    expect.arrayContaining(["claude", "chatgpt", "grok"]),
  );
});
