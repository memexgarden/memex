import { expect, test, vi } from "vitest";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { MemexGardenAnalyticsService } from "./memex-garden-analytics-service";

const DELETION_KEY = "5e".repeat(32);

function setup(
  answer: () => Response,
  deletionKey: string | null = DELETION_KEY,
) {
  const request = vi.fn<typeof fetch>(async () => answer());
  const service = new MemexGardenAnalyticsService({
    fetch: request,
    hostedOrigin: "https://memex.garden",
  });
  return {
    request,
    remove: () =>
      runBoundaryEffect(
        service.deletePerson({ userId: "user-1", deletionKey }),
      ),
  };
}

test("sends only the random key of the account to memex.garden", async () => {
  const { request, remove } = setup(() => Response.json({ ok: true }));
  await remove();
  expect(request).toHaveBeenCalledOnce();
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe("https://memex.garden/api/delete-usage-data");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
  });
  expect(JSON.parse(String(init?.body))).toEqual({ deletionKey: DELETION_KEY });
});

test("asks for nothing when the account never sent any", async () => {
  const { request, remove } = setup(() => Response.json({ ok: true }), null);
  await remove();
  expect(request).not.toHaveBeenCalled();
});

test("fails when memex.garden refuses or cannot be reached", async () => {
  await expect(
    setup(() => Response.json({}, { status: 429 })).remove(),
  ).rejects.toThrow("memex.garden did not delete the usage data (HTTP 429)");
  await expect(
    setup(() => {
      throw new TypeError("fetch failed");
    }).remove(),
  ).rejects.toThrow("Could not reach memex.garden");
});
