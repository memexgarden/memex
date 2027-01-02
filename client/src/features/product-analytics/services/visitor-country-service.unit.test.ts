import { Effect } from "effect";
import { expect, test } from "vitest";
import { VisitorCountryService } from "./visitor-country-service";

const read = (answer: () => Promise<Response>) =>
  Effect.runPromise(new VisitorCountryService({ fetch: answer }).read());

test("reads the country that Cloudflare names", async () => {
  const trace = "fl=123\nh=memex.garden\nip=192.0.2.1\nloc=DE\ntls=TLSv1.3\n";
  expect(await read(async () => new Response(trace))).toBe("DE");
});

test("reads the country again with the same work", async () => {
  const service = new VisitorCountryService({
    fetch: async (_address, options) => {
      options?.signal?.throwIfAborted();
      return new Response("loc=DE\n");
    },
  });
  const work = service.read();
  expect(await Effect.runPromise(work)).toBe("DE");
  expect(await Effect.runPromise(work)).toBe("DE");
});

test("stops the request when the answer takes too long to arrive", async () => {
  let request: AbortSignal | null | undefined;
  const service = new VisitorCountryService({
    fetch: async (_address, options) => {
      request = options?.signal;
      // The first part arrives, and the rest does not.
      return new Response(new ReadableStream());
    },
  });
  expect(await Effect.runPromise(service.read())).toBeNull();
  expect(request?.aborted).toBe(true);
});

test("knows no country when the answer is missing or something else", async () => {
  // The last two are for an unknown country and for Tor.
  for (const text of ["<html></html>", "loc=XX\n", "loc=T1\n"])
    expect(await read(async () => new Response(text))).toBeNull();
  expect(
    await read(async () => new Response("loc=US", { status: 404 })),
  ).toBeNull();
  expect(await read(() => Promise.reject(new Error("offline")))).toBeNull();
});
