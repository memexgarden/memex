import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:https";
import { answerPage, replayDomains } from "../page-recordings.ts";
import {
  answerStandIn,
  isStandInHost,
  standInDomains,
} from "./youtube-stand-in/server.ts";

// Only this worker holds the private key. Each Chrome launch gets its pin.
let workerCertificate: ReturnType<typeof generateCertificate> | undefined;

function generateCertificate() {
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const cert = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE"));
  const key = pem.slice(0, pem.indexOf("-----BEGIN CERTIFICATE"));
  const spki = new X509Certificate(cert).publicKey.export({
    format: "der",
    type: "spki",
  });
  const pin = createHash("sha256").update(spki).digest("base64");
  return { key, cert, pin };
}

// CDP page routes miss the extension worker and the first request of a popup.
export async function startPageServer({
  hostRules = [],
  certificatePins = [],
}: { hostRules?: string[]; certificatePins?: string[] } = {}) {
  workerCertificate ??= generateCertificate();
  const { key, cert, pin } = workerCertificate;
  const server = createServer({ key, cert }, (request, response) =>
    (isStandInHost(request.headers.host) ||
      request.url === "/stand-in/clip-19-seconds.webm"
      ? answerStandIn
      : answerPage)(request, response),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No replay port");
  const rules = [...replayDomains, ...standInDomains()].flatMap((domain) =>
    [domain, "*." + domain].map(
      (host) => `MAP ${host} 127.0.0.1:${address.port}`,
    ),
  );
  return {
    args: [
      `--ignore-certificate-errors-spki-list=${[pin, ...certificatePins].join(",")}`,
      `--host-resolver-rules=${["MAP *.sentry.io ~NOTFOUND", ...hostRules, ...rules].join(", ")}`,
      "--no-proxy-server",
    ],
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
