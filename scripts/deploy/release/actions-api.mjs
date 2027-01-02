import { extractNextLink } from "./ledger.mjs";

/** Errors name the operation and status only, so no response text is logged. */
export async function fetchJson(fetchImpl, url, headers) {
  const operation = `GitHub API GET ${new URL(url).pathname}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new Error(`${operation} ${timedOut ? "timed out" : "got no response"}`);
  }
  if (!response.ok) {
    throw new Error(`${operation} failed (${response.status})`);
  }
  try {
    const text = await response.text();
    return { data: text ? JSON.parse(text) : null, headers: response.headers };
  } catch {
    throw new Error(`${operation} returned an unreadable response`);
  }
}

export async function fetchRunJobs({
  apiBaseUrl,
  owner,
  repo,
  runId,
  headers,
  fetchImpl,
  maxPages = 5,
}) {
  const jobs = [];
  let nextUrl = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${encodeURIComponent(String(runId))}/jobs?per_page=100`;
  for (let page = 0; page < maxPages && nextUrl; page += 1) {
    const { data, headers: resHeaders } = await fetchJson(
      fetchImpl,
      nextUrl,
      headers,
    );
    if (Array.isArray(data?.jobs)) jobs.push(...data.jobs);
    nextUrl = extractNextLink(resHeaders?.get?.("link") ?? null);
  }
  return jobs;
}
