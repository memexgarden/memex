import { createHash, createHmac } from "node:crypto";

export type S3Key = { accessKeyId: string; secretAccessKey: string };

// Each GET request has an empty body.
const BODY_HASH = createHash("sha256").update("").digest("hex");

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

/**
 * The headers of a GET request with AWS Signature Version 4, which the S3 API
 * requires. The URL must have no query and only characters that need no escape.
 */
export function signS3GetRequest({
  url,
  key,
  region,
  now,
  headers = {},
}: {
  url: URL;
  key: S3Key;
  region: string;
  now: Date;
  /** More headers to sign, with names in lower case. */
  headers?: Record<string, string>;
}): Record<string, string> {
  const timestamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = timestamp.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const sent = {
    ...headers,
    "x-amz-content-sha256": BODY_HASH,
    "x-amz-date": timestamp,
  };
  const signed = Object.entries({ ...sent, host: url.host }).toSorted(
    ([left], [right]) => (left < right ? -1 : 1),
  );
  const signedNames = signed.map(([name]) => name).join(";");
  const canonicalRequest = [
    "GET",
    url.pathname,
    "",
    ...signed.map(([name, value]) => `${name}:${value}`),
    "",
    signedNames,
    BODY_HASH,
  ].join("\n");
  const signingKey = [date, region, "s3", "aws4_request"].reduce<
    string | Buffer
  >(hmac, `AWS4${key.secretAccessKey}`);
  const signature = hmac(
    signingKey,
    [
      "AWS4-HMAC-SHA256",
      timestamp,
      scope,
      createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n"),
  ).toString("hex");
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${key.accessKeyId}/${scope}, SignedHeaders=${signedNames}, Signature=${signature}`,
  };
}
