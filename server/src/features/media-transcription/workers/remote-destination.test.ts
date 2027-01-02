import { beforeEach, expect, it, vi } from "vitest";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ default: { lookup }, lookup }));

const load = async (file: string) =>
  import(new URL(file, import.meta.url).href);

const dnsError = (code: string) =>
  Object.assign(new Error(`queryA ${code} media.example`), { code });

beforeEach(() => {
  lookup.mockReset();
});

it("reports a failed name lookup as an outage and not as a blocked address", async () => {
  const { resolvePublicRemoteDestination } = await load(
    "./remote-destination.mjs",
  );
  const outage = dnsError("EAI_AGAIN");
  lookup.mockRejectedValueOnce(outage);

  await expect(
    resolvePublicRemoteDestination("https://media.example/audio.m4a"),
  ).rejects.toMatchObject({
    cause: outage,
    message: "Remote media host lookup failed",
    statusCode: 503,
  });
});

it("says that a host does not exist", async () => {
  const { resolvePublicRemoteDestination } = await load(
    "./remote-destination.mjs",
  );
  lookup.mockRejectedValueOnce(dnsError("ENOTFOUND"));

  await expect(
    resolvePublicRemoteDestination("https://media.example/audio.m4a"),
  ).rejects.toMatchObject({
    message: "Remote media host was not found",
    statusCode: 422,
  });
});

it("still blocks a name that points to a private address", async () => {
  const { resolvePublicRemoteDestination } = await load(
    "./remote-destination.mjs",
  );
  lookup.mockResolvedValueOnce([{ address: "10.0.0.8", family: 4 }]);

  await expect(
    resolvePublicRemoteDestination("https://media.example/audio.m4a"),
  ).rejects.toMatchObject({
    message: "Blocked remote media URL",
    statusCode: 422,
  });
});

it("looks up the segment host again after an outage", async () => {
  const [{ createHlsSegmentDownloads }, { runBoundaryEffect }, { Effect }] =
    await Promise.all([
      load("./hls-ffmpeg-input.mjs"),
      load("./boundary-effect.mjs"),
      import("effect"),
    ]);
  const { fetchRemote } = createHlsSegmentDownloads();
  const fetchSegment = () =>
    runBoundaryEffect(
      Effect.scoped(fetchRemote("https://media.example/1.ts", {})),
    );
  lookup.mockRejectedValueOnce(dnsError("EAI_AGAIN"));
  await expect(fetchSegment()).rejects.toMatchObject({ statusCode: 503 });

  lookup.mockResolvedValueOnce([{ address: "10.0.0.8", family: 4 }]);
  await expect(fetchSegment()).rejects.toMatchObject({ statusCode: 422 });
  expect(lookup).toHaveBeenCalledTimes(2);
});
