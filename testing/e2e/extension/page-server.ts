import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:https";
import { answerPage, replayDomains } from "../page-recordings.ts";

// CDP page routes miss the extension worker and the first request of a popup.
// Keep the private key in memory and trust it only for this Chrome process.
export async function startPageServer({
  hostRules = [],
  certificatePins = [],
}: { hostRules?: string[]; certificatePins?: string[] } = {}) {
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
  const server = createServer({ key, cert }, answerPage);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No replay port");
  const rules = [...replayDomains].flatMap((domain) =>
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
