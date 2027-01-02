import spokenPost from "../../../server/src/features/twitter/testing/preview-seeds/oli_tools/tweet-2003467669782032737.cloudflare-transcription.json" with { type: "json" };

// The video of the X post that the transcription belongs to.
const VIDEO = "video.twimg.com/amplify_video/2003396771217547264/";

/** The transcription service needs a paid provider, so a recording answers. */
export async function answerTranscription(request: Request): Promise<Response> {
  const { url = "" } = (await request.json()) as { url?: string };
  if (url.includes(VIDEO)) return Response.json(spokenPost);
  return Response.json(
    { error: `No recorded transcription of ${url}` },
    { status: 404 },
  );
}
