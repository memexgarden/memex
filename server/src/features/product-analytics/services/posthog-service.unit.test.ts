import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { createHostedAnalyticsId } from "@app/common/features/product-analytics/utils/analytics-id";
import { expect, test, vi } from "vitest";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { PostHogService } from "./posthog-service";

const cryptoService = new CryptoService(globalThis.crypto);

function setup({
  apiKey = "key",
  answer = () => Response.json({ persons_found: 1 }, { status: 202 }),
} = {}) {
  const request = vi.fn<typeof fetch>(async () => answer());
  const service = new PostHogService({
    crypto: cryptoService,
    fetch: request,
    apiKey,
    projectId: "7",
  });
  return {
    request,
    remove: () =>
      runBoundaryEffect(
        service.deletePerson({ userId: "user-1", deletionKey: null }),
      ),
  };
}

test("deletes the events and recordings under the code of the account", async () => {
  const { request, remove } = setup();
  await remove();
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe(
    "https://us.posthog.com/api/projects/7/persons/bulk_delete/",
  );
  expect(JSON.parse(String(init?.body))).toEqual({
    distinct_ids: [
      await runBoundaryEffect(createHostedAnalyticsId(cryptoService, "user-1")),
    ],
    delete_events: true,
    delete_recordings: true,
  });
});

test("fails when hosted Memex has no key, because the usage data would stay", async () => {
  const { request, remove } = setup({ apiKey: "" });
  await expect(remove()).rejects.toThrow("POSTHOG_PERSONAL_API_KEY");
  expect(request).not.toHaveBeenCalled();
});

test("fails when the provider refuses or reports an error", async () => {
  await expect(
    setup({ answer: () => new Response("", { status: 403 }) }).remove(),
  ).rejects.toThrow("403");
  await expect(
    setup({
      answer: () => Response.json({ deletion_errors: [{}] }, { status: 202 }),
    }).remove(),
  ).rejects.toThrow("could not delete");
});
