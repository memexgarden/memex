import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MobileContentScriptService } from "./mobile-content-script-service";
import type { MobileContentScriptServiceDeps } from "./types";

const source = 'console.log("Größe ✓ 📱");';
const digest = (encoding: "hex" | "base64") =>
  createHash("sha256").update(source).digest(encoding);

function setup(
  crypto: ReturnType<MobileContentScriptServiceDeps["loadCrypto"]>,
) {
  const loadCrypto = vi.fn(() => crypto);
  const service = new MobileContentScriptService({
    fetch: () => Promise.reject(new Error("No request expected")),
    loadCrypto,
  });
  return { service, loadCrypto };
}

it("hashes in JavaScript when the app has no native crypto module", async () => {
  const { service, loadCrypto } = setup(null);
  expect(loadCrypto).not.toHaveBeenCalled();
  expect(await service.calculateSha256(source, "hex")).toBe(digest("hex"));
  expect(await service.calculateSha256(source, "base64")).toBe(
    digest("base64"),
  );
  expect(loadCrypto).toHaveBeenCalledOnce();
});

it("hashes with the native module and passes its failure on", async () => {
  const digestStringAsync = vi.fn(
    async (_algorithm: string, value: string, options?: { encoding: string }) =>
      createHash("sha256")
        .update(value)
        .digest(options?.encoding as "hex" | "base64"),
  );
  const { service } = setup({
    digestStringAsync,
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    CryptoEncoding: { HEX: "hex", BASE64: "base64" },
  } as never);
  expect(await service.calculateSha256(source, "hex")).toBe(digest("hex"));
  expect(await service.calculateSha256(source, "base64")).toBe(
    digest("base64"),
  );
  expect(digestStringAsync).toHaveBeenCalledTimes(2);

  digestStringAsync.mockRejectedValueOnce(new Error("Native digest failed"));
  await expect(service.calculateSha256(source, "hex")).rejects.toThrow(
    "Native digest failed",
  );
});
