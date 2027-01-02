type Client = {
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
};
export function pauseJobs(client: Client): Promise<void>;
export function resumeJobs(
  client: Client,
  log: (message: string) => void,
): Promise<void>;
