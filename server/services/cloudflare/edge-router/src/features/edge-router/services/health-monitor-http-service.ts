import {
  HEALTH_PROBE_TIMEOUT_MS,
  type HealthMonitorHttpServiceInterface,
} from "../types";
import { attempt } from "../utils/attempt";

const HEALTH_ALERT_WEBHOOK_TIMEOUT_MS = 5_000;

export class HealthMonitorHttpService implements HealthMonitorHttpServiceInterface {
  probe(url: string, headers?: Record<string, string>) {
    return attempt((signal) =>
      fetch(url, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
        ]),
      }),
    );
  }

  sendAlert(input: { url: string; body: string }) {
    return attempt((signal) =>
      fetch(input.url, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
        },
        body: input.body,
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(HEALTH_ALERT_WEBHOOK_TIMEOUT_MS),
        ]),
      }),
    );
  }
}
