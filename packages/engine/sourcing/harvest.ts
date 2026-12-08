/**
 * Index paging for the registry harvest (apps/local/scripts/harvest-registry.mts),
 * kept here so the retry and the date rule are tested.
 *
 * Found 2026-12-07: the Common Crawl index answered 504 on and off for a whole
 * harvest. A page that failed was read as an empty page (only 503 was retried),
 * a page count that failed was read as one page, and the file was written with
 * that day's harvested_at. Four ATSes got no new boards in a month, and the
 * dated file silenced the staleness warning. Now every 5xx, 429 and network
 * error is retried with a growing pause, a page that still fails is counted,
 * and a harvest with any failed page keeps the date of the last complete one.
 */

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export interface RetryOptions {
  /** Attempts in all, the first included. Default 6. */
  attempts?: number;
  /** Pause before the second attempt, in ms; doubled before each further one. Default 5 s. */
  baseDelayMs?: number;
  /** Time limit of one attempt, in ms. Default 300 s (wildcard-domain pages stream slowly). */
  timeoutMs?: number;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** The outcome of one index request: its body, past the last page (404), or failed after every retry. */
export type IndexReply = { kind: "ok"; body: string } | { kind: "past_end" } | { kind: "failed"; reason: string };

/** Worth another attempt: a server error, a rate limit, or no answer at all. */
const retryable = (status: number) => status >= 500 || status === 429;

export async function fetchIndex(url: string, opts: RetryOptions = {}): Promise<IndexReply> {
  const attempts = opts.attempts ?? 6;
  const base = opts.baseDelayMs ?? 5_000;
  const doFetch = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let reason = "no attempt";
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(base * 2 ** (i - 1));
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 300_000) });
      if (res.status === 404) return { kind: "past_end" };
      if (res.ok) return { kind: "ok", body: await res.text() };
      reason = `HTTP ${res.status}`;
      if (!retryable(res.status)) break;
    } catch (e) {
      reason = e instanceof Error ? e.message.split("\n")[0] : String(e);
    }
  }
  return { kind: "failed", reason };
}

/** URLs of one index page (one JSON object per line); lines that do not parse are skipped. */
export function parseIndexPage(body: string): string[] {
  return body
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return (JSON.parse(line) as { url?: string }).url ?? "";
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

/** Pages a query has, or null when the count itself could not be read. */
export async function fetchPageCount(url: string, opts: RetryOptions = {}): Promise<number | null> {
  const reply = await fetchIndex(url, { timeoutMs: 60_000, ...opts });
  if (reply.kind !== "ok") return null;
  try {
    const pages = (JSON.parse(reply.body) as { pages?: unknown }).pages;
    return typeof pages === "number" && pages > 0 ? pages : null;
  } catch {
    return null;
  }
}

export interface PatternOutcome {
  ats: string;
  /** Pages asked for. */
  pages: number;
  /** Pages that failed after every retry (a failed page count counts as one). */
  failed_pages: number;
  new_boards: number;
}

/**
 * The harvested_at to write. A harvest of every pattern with no failed page is
 * complete and dates the file today; otherwise the file keeps the date of the
 * last complete harvest (undefined when there was none), so the sweep's
 * staleness warning stays on until a harvest succeeds. A harvest limited to
 * some ATSes (--only) is not complete either.
 */
export function harvestDate(input: {
  outcomes: PatternOutcome[];
  allPatterns: boolean;
  previous: string | undefined;
  now: string;
}): { harvested_at: string | undefined; complete: boolean } {
  const complete = input.allPatterns && input.outcomes.every((o) => o.failed_pages === 0);
  return { harvested_at: complete ? input.now : input.previous, complete };
}
