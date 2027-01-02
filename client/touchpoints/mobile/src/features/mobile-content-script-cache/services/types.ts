import type * as ExpoCrypto from "expo-crypto";

export interface MobileContentScriptFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface MobileContentScriptServiceInterface {
  fetch(
    url: string,
    init?: { cache?: "no-store"; signal?: AbortSignal },
  ): Promise<MobileContentScriptFetchResponse>;
  calculateSha256(value: string, encoding: "hex" | "base64"): Promise<string>;
}

export interface MobileContentScriptServiceDeps {
  fetch: (
    url: string,
    init?: { cache?: "no-store"; signal?: AbortSignal },
  ) => Promise<MobileContentScriptFetchResponse>;
  /** Null when the installed app has no native crypto module. */
  loadCrypto: () => Pick<
    typeof ExpoCrypto,
    "digestStringAsync" | "CryptoDigestAlgorithm" | "CryptoEncoding"
  > | null;
}
