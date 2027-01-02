import { createFunctionHandler } from "../_shared/wrapper.ts";
import { backgroundWorkerServiceAuth } from "~/features/core/utils/background-worker-service-auth.ts";
import { DebugEmbeddingLogic } from "./debug-embedding-logic.ts";
import { VertexEmbeddingService } from "./vertex-embedding-service.ts";
import { parseDebugEmbeddingInput } from "./parse-debug-embedding-input.ts";

const jsonHeaders = {
  "Content-Type": "application/json",
};

function createDebugEmbeddingLogic(): DebugEmbeddingLogic {
  const vertexService = new VertexEmbeddingService(
    {
      projectId: process.env.FIREBASE_PROJECT_ID?.trim() ?? "",
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL?.trim() ?? "",
      privateKey:
        process.env.FIREBASE_PRIVATE_KEY?.replaceAll("\\n", "\n") ?? "",
    },
    fetch.bind(globalThis),
    crypto.subtle,
    Date.now,
  );
  return new DebugEmbeddingLogic(vertexService);
}

const handler = createFunctionHandler(
  { serviceAuth: backgroundWorkerServiceAuth },
  async (body) => {
    const parsed = parseDebugEmbeddingInput(body);
    const result =
      "error" in parsed
        ? { status: 400, body: { error: parsed.error } }
        : await createDebugEmbeddingLogic().execute(parsed.input);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: jsonHeaders,
    });
  },
);

export default (request: Request) => {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: jsonHeaders,
    });
  }

  return handler(request);
};
