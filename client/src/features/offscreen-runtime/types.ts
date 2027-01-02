import type { Effect } from "effect";

export interface OffscreenDocumentServiceInterface {
  isSupported(): boolean;
  getRuntimeUrl(path: string): string;
  getOffscreenDocumentUrls(): Promise<string[]>;
  createDocument(path: string): Effect.Effect<void, unknown>;
}
