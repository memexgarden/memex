export class InvalidEnrichmentRequestError extends Error {
  readonly httpStatus = 400;
  readonly errorCode = "invalid_enrichment_request";

  constructor(message: string) {
    super(message);
    this.name = "InvalidEnrichmentRequestError";
  }
}
