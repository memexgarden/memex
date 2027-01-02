import { requestWorkerRun } from "../../core/utils/request-worker-run";
import type { ContentProcessingRunnerServiceInterface } from "../types";

export class HttpContentProcessingRunnerService implements ContentProcessingRunnerServiceInterface {
  constructor(
    private readonly deps: { serviceUrl: string; authToken?: string },
  ) {}

  trigger(input: { processingRequestId: string }) {
    return requestWorkerRun({
      serviceUrl: this.deps.serviceUrl,
      authToken: this.deps.authToken,
      runnerName: "content-processing",
      payload: input,
    });
  }
}
