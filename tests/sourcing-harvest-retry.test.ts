import { describe, expect, it } from "vitest";
import { fetchIndex, fetchPageCount, harvestDate, parseIndexPage, type FetchLike } from "@kairos/engine/sourcing/harvest";

// 2026-12-07: the Common Crawl index answered 504 on and off; a failed page was
// read as empty, a failed page count as one page, and the file was dated today.

const reply = (status: number, body = "") => ({ status, ok: status >= 200 && status < 300, text: async () => body });
const scripted = (...steps: (number | Error)[]) => {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const s = steps.shift() ?? 200;
    if (s instanceof Error) throw s;
    return reply(s, s === 200 ? '{"url":"https://jobs.ashbyhq.com/acme/1"}\n{"pages": 3}' : "");
  };
  return { fetch, calls };
};
const pauses: number[] = [];
const sleep = async (ms: number) => void pauses.push(ms);

describe("fetchIndex", () => {
  it("retries a 504, a 503, a 429 and a network error with a growing pause", async () => {
    pauses.length = 0;
    const { fetch, calls } = scripted(504, 503, 429, new Error("socket hang up"), 200);
    const r = await fetchIndex("u", { fetch, sleep, baseDelayMs: 10 });
    expect(r.kind).toBe("ok");
    expect(calls).toHaveLength(5);
    expect(pauses).toEqual([10, 20, 40, 80]);
  });

  it("reports a page that fails every attempt as failed, not as an empty page", async () => {
    const { fetch, calls } = scripted(504, 504, 504);
    const r = await fetchIndex("u", { fetch, sleep, attempts: 3, baseDelayMs: 1 });
    expect(r).toEqual({ kind: "failed", reason: "HTTP 504" });
    expect(calls).toHaveLength(3);
  });

  it("does not retry a 400, and reads a 404 as past the last page", async () => {
    const bad = scripted(400);
    expect((await fetchIndex("u", { fetch: bad.fetch, sleep })).kind).toBe("failed");
    expect(bad.calls).toHaveLength(1);
    const end = scripted(404);
    expect(await fetchIndex("u", { fetch: end.fetch, sleep })).toEqual({ kind: "past_end" });
  });
});

describe("fetchPageCount", () => {
  it("is null when the count cannot be read (was: 1 page)", async () => {
    const { fetch } = scripted(504, 504);
    expect(await fetchPageCount("u", { fetch, sleep, attempts: 2, baseDelayMs: 1 })).toBeNull();
    const garbage: FetchLike = async () => reply(200, "<html>");
    expect(await fetchPageCount("u", { fetch: garbage, sleep })).toBeNull();
    const ok: FetchLike = async () => reply(200, '{"pages": 7}');
    expect(await fetchPageCount("u", { fetch: ok, sleep })).toBe(7);
  });
});

describe("parseIndexPage", () => {
  it("reads one URL per JSON line and skips broken lines", () => {
    expect(parseIndexPage('{"url":"a"}\nnot json\n\n{"url":"b"}\n')).toEqual(["a", "b"]);
  });
});

describe("harvestDate", () => {
  const ok = { ats: "greenhouse", pages: 24, failed_pages: 0, new_boards: 3 };
  const bad = { ats: "ashby", pages: 24, failed_pages: 2, new_boards: 0 };
  it("dates a complete harvest today", () => {
    expect(harvestDate({ outcomes: [ok], allPatterns: true, previous: "2026-10-13", now: "2026-12-07" })).toEqual({ harvested_at: "2026-12-07", complete: true });
  });
  it("keeps the last complete date when any pattern had a failed page", () => {
    expect(harvestDate({ outcomes: [ok, bad], allPatterns: true, previous: "2026-10-13", now: "2026-12-07" })).toEqual({ harvested_at: "2026-10-13", complete: false });
  });
  it("keeps it for a harvest of some ATSes only (--only)", () => {
    expect(harvestDate({ outcomes: [ok], allPatterns: false, previous: "2026-10-13", now: "2026-12-07" }).harvested_at).toBe("2026-10-13");
  });
});
