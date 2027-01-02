import { createServer } from "node:http";
import { createSocialProvider } from "../src/features/core/live/create-social-provider";
import { providerResponseTape } from "../src/features/core/live/provider-response-tape";
import { createStandaloneSocialHandler } from "../src/features/social-content/handlers/standalone-social";
import { StandaloneSocialLogic } from "../src/features/social-content/logic/standalone-social-logic";
import { resolveSocialContentProviderConfig } from "../src/features/social-content/utils/provider-config";

const config = resolveSocialContentProviderConfig();
const provider = createSocialProvider(config, providerResponseTape);
const host = process.env.MEMEX_SOCIAL_SERVER_HOST?.trim() || "127.0.0.1";
const port = Number(process.env.MEMEX_SOCIAL_SERVER_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(
    "MEMEX_SOCIAL_SERVER_PORT must be a port number from 1 to 65535",
  );
}
const handler = createStandaloneSocialHandler({
  config,
  serverKey: process.env.MEMEX_SOCIAL_SERVER_KEY,
  logic: new StandaloneSocialLogic({
    config,
    storage: {},
    services: { socialContent: provider },
  }),
});
createServer(handler).listen(port, host);
