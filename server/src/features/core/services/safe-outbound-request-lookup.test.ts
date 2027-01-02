import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { OutboundRequestBlockedError } from "../utils/outbound-request-safety";
import { SafeOutboundRequestService } from "./safe-outbound-request-service";

const dnsServer = vi.hoisted(() => ({
  addresses: [] as string[],
  unanswered: 0,
}));

vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...actual,
    // The system lookup during the outage: it never ends.
    lookup: () => {
      dnsServer.unanswered += 1;
      return new Promise(() => undefined);
    },
    Resolver: class extends actual.Resolver {
      constructor(...options: ConstructorParameters<typeof actual.Resolver>) {
        super(...options);
        this.setServers(dnsServer.addresses);
      }
    },
  };
});

const TYPE_A = 1;
const TRUNCATED = 0x0200;
const NAME_NOT_FOUND = 3;
const SERVER_FAILURE = 2;
const PUBLIC = [93, 184, 216, 34];
const PRIVATE = [10, 0, 0, 8];

function readName(question: Buffer): string {
  const labels: string[] = [];
  for (let at = 12; question[at]; at += question[at]! + 1) {
    labels.push(question.toString("latin1", at + 1, at + 1 + question[at]!));
  }
  return labels.join(".").toLowerCase();
}

/** Answers like a DNS server, with the shortest messages of RFC 1035. */
function answer(question: Buffer): Buffer {
  const name = readName(question);
  const questionEnd = 12 + name.length + 2 + 4;
  const type = question.readUInt16BE(questionEnd - 4);
  const header = Buffer.alloc(12);
  question.copy(header, 0, 0, 2);
  header.writeUInt16BE(1, 4);
  let flags = 0x8180;
  let record = Buffer.alloc(0);
  if (name === "stuck.example") flags |= TRUNCATED;
  else if (name === "half-stuck.example") {
    flags |= type === TYPE_A ? SERVER_FAILURE : TRUNCATED;
  } else if (name === "missing.example") flags |= NAME_NOT_FOUND;
  else if (name === "half-private.example" && type !== TYPE_A) {
    flags |= TRUNCATED;
  } else if (type === TYPE_A) {
    const address = name === "half-private.example" ? PRIVATE : PUBLIC;
    header.writeUInt16BE(1, 6);
    record = Buffer.from([0xc0, 12, 0, TYPE_A, 0, 1, 0, 0, 0, 60, 0, 4]);
    record = Buffer.concat([record, Buffer.from(address)]);
  }
  header.writeUInt16BE(flags, 2);
  return Buffer.concat([header, question.subarray(12, questionEnd), record]);
}

const silentConnections = new Set<Socket>();
const stopServers: (() => void)[] = [];

/** Answers over UDP. Accepts a question over TCP and never answers it. */
async function startDnsServer(): Promise<string> {
  const tcp = createServer((socket) => {
    silentConnections.add(socket);
    dnsServer.unanswered += 1;
    socket.on("error", () => undefined).resume();
  });
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const { port } = tcp.address() as AddressInfo;
  const udp = createSocket("udp4");
  udp.on("message", (question, client) =>
    udp.send(answer(question), client.port, client.address),
  );
  udp.bind(port, "127.0.0.1");
  await once(udp, "listening");
  stopServers.push(() => {
    tcp.close();
    udp.close();
  });
  return `127.0.0.1:${port}`;
}

beforeAll(async () => {
  // The tries of three silent servers take longer than the limit of a lookup.
  for (let server = 0; server < 3; server += 1) {
    dnsServer.addresses.push(await startDnsServer());
  }
});

afterAll(() => {
  for (const socket of silentConnections) socket.destroy();
  for (const stop of stopServers) stop();
});

const load = (hostname: string, timeoutMs?: number) =>
  Effect.runPromise(
    new SafeOutboundRequestService(
      async () => new Response("page"),
    ).fetchTextEffect(`https://${hostname}/`, { timeoutMs }),
  );

it("gives up on a host whose DNS server stays silent, and loads other pages meanwhile", async () => {
  const stuck = Promise.allSettled(
    Array.from({ length: 8 }, () => load("stuck.example")),
  );
  await vi.waitFor(() => expect(dnsServer.unanswered).toBeGreaterThan(0));

  const started = Date.now();
  await expect(load("page.example", 5_000)).resolves.toMatchObject({
    body: "page",
  });
  expect(Date.now() - started).toBeLessThan(1_000);

  // Callers try a page again after a timeout, and not after a refusal.
  for (const result of await stuck) {
    expect(result).toMatchObject({
      status: "rejected",
      reason: {
        name: "TimeoutError",
        message: "Outbound host lookup timed out",
      },
    });
  }
}, 20_000);

it("refuses a host that does not exist", async () => {
  await expect(load("missing.example")).rejects.toBeInstanceOf(
    OutboundRequestBlockedError,
  );
});

it.concurrent(
  "reports a timeout when one address family fails and the other gets no answer",
  async () => {
    await expect(load("half-stuck.example")).rejects.toMatchObject({
      name: "TimeoutError",
    });
  },
  20_000,
);

it.concurrent(
  "refuses a private address although the other family stays silent past the limit",
  async () => {
    await expect(load("half-private.example")).rejects.toBeInstanceOf(
      OutboundRequestBlockedError,
    );
  },
  20_000,
);
