import { Effect } from "effect";
import { expect, it } from "vitest";
import { PageInteractionsObjectStorage } from "./page-interactions-object-storage";

type Deps = ConstructorParameters<typeof PageInteractionsObjectStorage>[0];

function sign(answer: unknown) {
  const storage = new PageInteractionsObjectStorage({
    openObjectReads: () => ({ createSignedUrl: async () => answer }),
  } as unknown as Deps);
  return Effect.runPromise(
    storage.createSignedUrl({ bucket: "pdfs", path: "a.pdf", expiresIn: 60 }),
  );
}
const failure = (status: number) =>
  Object.assign(new Error(`Status ${status}`), { status });

it("gives no URL only for an object that does not exist", async () => {
  const signedUrl = "https://memex.test/a.pdf";
  await expect(sign({ data: { signedUrl }, error: null })).resolves.toBe(
    signedUrl,
  );
  await expect(sign({ data: null, error: failure(404) })).resolves.toBeNull();
  await expect(sign({ data: null, error: failure(503) })).rejects.toThrow(
    "Status 503",
  );
});
