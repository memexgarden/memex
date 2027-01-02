import { expect, it } from "vitest";
import { signS3GetRequest } from "./sign-s3-get-request";

// "GET Object" in the examples of Amazon. The ID of the key is not in the signature:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
it("signs the example request of Amazon as Amazon does", () => {
  const headers = signS3GetRequest({
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    key: {
      accessKeyId: "example",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
    region: "us-east-1",
    now: new Date("2013-05-24T00:00:00Z"),
    headers: { range: "bytes=0-9" },
  });

  expect(headers.authorization).toBe(
    "AWS4-HMAC-SHA256 Credential=example/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});
