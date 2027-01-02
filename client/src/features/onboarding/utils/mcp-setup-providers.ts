import { isLocalMemexHostname } from "@/features/core/utils/memex-url-utils";
import type { IconSource } from "../../icons/types";
import { PuzzleIcon } from "@/features/icons/ui";

export type McpSetupProviderId =
  "claude" | "claude-code" | "chatgpt" | "grok" | "openclaw" | "hermes" | "mcp";

export interface McpSetupProvider {
  id: McpSetupProviderId;
  label: string;
  icon: IconSource;
  /** 'oauth' providers sign in to Memex themselves; 'apiKey' ones send the key in the X-Api-Key header. */
  authMode: "oauth" | "apiKey";
  command?: string;
  instructions: string[];
}

const CLOUD_CONNECTORS: McpSetupProvider[] = [
  {
    id: "claude",
    label: "Claude",
    icon: "claude",
    authMode: "oauth",
    instructions: [
      'Open Claude → Settings → Connectors and click "Add custom connector".',
      'Name it "Memex" and paste the MCP URL.',
      "Click Connect and sign in to Memex.",
    ],
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    icon: "appChatgpt",
    authMode: "oauth",
    instructions: [
      "Open ChatGPT → Settings → Apps & Connectors → Advanced settings and turn on Developer mode.",
      'Click Create, name it "Memex" and paste the MCP URL.',
      "Choose OAuth as authentication, save, then sign in to Memex.",
      "Enable the Memex connector in a new chat.",
    ],
  },
  {
    id: "grok",
    label: "Grok",
    icon: "grok",
    authMode: "oauth",
    instructions: [
      'Open grok.com/connectors and click "New Connector".',
      'Choose Custom, name it "Memex" and paste the MCP URL.',
      "Finish the sign-in to Memex. Grok then lists the Memex tools.",
    ],
  },
];

const LOCAL_CLIENTS: McpSetupProvider[] = [
  {
    id: "openclaw",
    label: "OpenClaw",
    icon: "openclaw",
    authMode: "apiKey",
    instructions: [
      "Run `openclaw mcp add memex --url <MCP URL> --transport streamable-http`.",
      "In your OpenClaw config, add the header `X-Api-Key: <API key>` under `mcp.servers.memex.headers`.",
      "Restart the Gateway, then run `openclaw doctor --probe` to check the connection.",
    ],
  },
  {
    id: "hermes",
    label: "Hermes",
    icon: "hermesagent",
    authMode: "apiKey",
    instructions: [
      "Open `~/.hermes/config.yaml`.",
      "Under `mcp_servers`, add a `memex` entry with `url: <MCP URL>` and `headers: { X-Api-Key: <API key> }`.",
      "Run `/reload-mcp` in Hermes to load the Memex tools.",
    ],
  },
  {
    id: "mcp",
    label: "MCP",
    icon: PuzzleIcon,
    authMode: "apiKey",
    instructions: [
      "Add a streamable HTTP MCP server and paste the MCP URL.",
      "If your client supports OAuth, sign in to Memex when it asks.",
      "Otherwise send the API key in the `X-Api-Key` header.",
    ],
  },
];

function setupHostname(url: URL): string {
  const host = url.hostname.replace(/\.$/, "");
  // URL serializes IPv4-mapped addresses such as ::ffff:127.0.0.1 as ::ffff:7f00:1.
  const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/.exec(host);
  if (!mapped) return host;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

function needsLocalClient(url: URL): boolean {
  const host = setupHostname(url);
  return (
    url.protocol !== "https:" ||
    isLocalMemexHostname(host) ||
    (!host.includes(".") && !host.startsWith("[")) ||
    host === "home.arpa" ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host) ||
    /^(?:10\.\d+|127\.\d+|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/.test(
      host,
    ) ||
    /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(host)
  );
}

export function getMcpSetup(mcpUrl: string) {
  if (!needsLocalClient(new URL(mcpUrl))) {
    return {
      localOnly: false,
      providers: [...CLOUD_CONNECTORS, ...LOCAL_CLIENTS],
    };
  }
  const claudeCode: McpSetupProvider = {
    id: "claude-code",
    label: "Claude Code",
    icon: "claude",
    authMode: "oauth",
    command: `claude mcp add --transport http memex '${mcpUrl.replaceAll("'", "'\\''")}'`,
    instructions: [
      "Keep your SSH tunnel open if you use one.",
      "Run the command above in a terminal in your project folder.",
      "Open Claude Code in that folder. Run /mcp, choose memex and authenticate.",
      "Sign in to Memex and review the access request.",
    ],
  };
  return { localOnly: true, providers: [claudeCode, ...LOCAL_CLIENTS] };
}
