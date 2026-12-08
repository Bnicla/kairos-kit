import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBoardDetailed } from "@kairos/engine/sourcing/adapters";
import { passesAsRefreshed, prefilterAndRank, REFRESH_PENALTY } from "@kairos/engine/sourcing/filter";
import { rankable } from "@kairos/engine/sourcing/sweep";
import { buildTriagePrompt } from "@kairos/engine/sourcing/triage";
import { postingKey } from "@kairos/engine/sourcing/url-key";
import { updateSeenLedger, type SeenLedger } from "@kairos/engine/sourcing/seen-ledger";
import type { Posting, RankedPosting, SearchProfile } from "@kairos/engine/sourcing/types";

// 2026-12-07: a staff role first published in January and reopened in
// November was, dated by first publication, too old for the daily lane on the
// day it came back.

const profile: SearchProfile = {
  function_terms: ["product"],
  exclude_terms: [],
  locations: ["united states"],
  boost_terms: ["ai", "agent"],
  seniority_terms: ["staff", "principal"],
  max_age_days: 7,
};

let n = 0;
const mk = (over: Partial<Posting>): Posting => ({
  ats: "greenhouse",
  slug: "northwind",
  company: "Northwind",
  title: "Staff Product Manager, AI Agents",
  url: `https://northwind.example/jobs/search?gh_jid=${4400001 + n++}`,
  location: "United States",
  remote: false,
  posted_at: "2026-01-21T18:00:49.000Z",
  age_days: 320,
  refreshed_at: "2026-11-24T17:53:45.000Z",
  refreshed_age_days: 3,
  ...over,
});

describe("greenhouse adapter: refresh date", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  it("keeps first_published as the posting date and adds updated_at as the refresh date", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ jobs: [
      { title: "Staff PM", absolute_url: "https://x/1", first_published: "2026-01-21T13:00:49-05:00", updated_at: "2026-11-24T12:53:45-05:00" },
      { title: "PM same day", absolute_url: "https://x/2", first_published: "2026-11-20T10:00:00Z", updated_at: "2026-11-20T18:00:00Z" },
      { title: "PM no first_published", absolute_url: "https://x/3", updated_at: "2026-11-24T12:53:45-05:00" },
    ] })));
    const now = Date.parse("2026-11-27T12:00:00Z");
    const [old, sameDay, noFirst] = (await fetchBoardDetailed({ ats: "greenhouse", slug: "northwind" }, now)).postings;
    expect(old.posted_at).toBe("2026-01-21T18:00:49.000Z");
    expect(old.age_days).toBe(309);
    expect(old.refreshed_at).toBe("2026-11-24T17:53:45.000Z");
    expect(old.refreshed_age_days).toBe(2);
    expect(sameDay.refreshed_at).toBeUndefined(); // an edit on the day it was posted is no refresh
    expect(noFirst.refreshed_at).toBeUndefined(); // updated_at is already its posting date
  });
});

describe("daily lane: a refreshed requisition", () => {
  it("passes the recency gate when never surfaced, with a seniority title, refreshed inside the window", () => {
    const { survivors, stats } = prefilterAndRank([mk({})], profile, new Set(), []);
    expect(survivors).toHaveLength(1);
    expect(stats.gates.too_old.removed).toBe(0);
    expect(survivors[0].reasons[0]).toBe("refreshed 3d ago (first posted 320d ago)");
  });

  it("stays too old when the sweep surfaced it before, when the title has no seniority, or when the refresh is outside the window", () => {
    const seen = mk({});
    const out = prefilterAndRank(
      [
        seen,
        mk({ title: "Product Manager, Agents" }),
        mk({ title: "Staff Product Manager, Payments", refreshed_age_days: 13 }),
        mk({ title: "Staff Product Manager, Billing", refreshed_at: undefined, refreshed_age_days: undefined }),
      ],
      profile,
      new Set(),
      [],
      { surfacedUrls: new Set([postingKey(seen.url)]) },
    );
    expect(out.survivors).toHaveLength(0);
    expect(out.stats.gates.too_old.removed).toBe(4);
  });

  it("ranks below a new posting of the same fit", () => {
    const { survivors } = prefilterAndRank(
      [mk({ title: "Staff Product Manager, Agents" }), mk({ title: "Staff Product Manager, AI", posted_at: "2026-11-24T00:00:00Z", age_days: 3, refreshed_at: undefined, refreshed_age_days: undefined })],
      profile,
      new Set(),
      [],
    );
    expect(survivors.map((s) => s.title)).toEqual(["Staff Product Manager, AI", "Staff Product Manager, Agents"]);
    expect(survivors[0].rank_score - survivors[1].rank_score).toBe(REFRESH_PENALTY);
  });

  it("is rankable for the adapters' detail calls only as a seniority title", () => {
    const want = rankable(profile);
    expect(want(mk({}))).toBe(true);
    expect(want(mk({ title: "Product Manager" }))).toBe(false);
    expect(passesAsRefreshed(mk({ refreshed_age_days: 8 }), profile)).toBe(false);
  });
});

describe("deep lane: a refreshed requisition is aged from its refresh", () => {
  it("ranks a reopened role above an untouched one of the same company and fit", () => {
    const { survivors } = prefilterAndRank(
      [
        mk({ title: "Staff Product Manager, Agents", refreshed_at: undefined, refreshed_age_days: undefined }),
        mk({ title: "Staff Product Manager, AI", refreshed_age_days: 13 }),
      ],
      profile,
      new Set(),
      [],
      { deepScan: true },
    );
    expect(survivors.map((s) => s.title)).toEqual(["Staff Product Manager, AI", "Staff Product Manager, Agents"]);
    expect(survivors[0].rank_score).toBe(-6.5 + 8 + 6);
    expect(survivors[0].reasons[0]).toBe("refreshed 13d ago (first posted 320d ago)");
  });
});

describe("triage prompt", () => {
  it("tells the model the role was reopened", () => {
    const ranked = { ...mk({}), location_fit: "match", reasons: [], rank_score: 0 } as RankedPosting;
    expect(buildTriagePrompt([ranked], "PM")).toContain("posted: 320d ago (reopened or refreshed 3d ago)");
  });
});

describe("a Greenhouse job whose id is only in the query (2026-12-07: all 744 jobs of one board were one key)", () => {
  it("keeps gh_jid in the key when the path lacks it, and drops the query when the path has it", () => {
    expect(postingKey("https://northwind.example/jobs/search?gh_jid=4400001")).toBe("https://northwind.example/jobs/search?gh_jid=4400001");
    expect(postingKey("https://northwind.example/jobs/search?gh_jid=4400001&utm_source=x")).toBe("https://northwind.example/jobs/search?gh_jid=4400001");
    expect(postingKey("https://northwind.example/jobs/search?utm_source=x&gh_jid=4400002")).toBe("https://northwind.example/jobs/search?gh_jid=4400002");
    expect(postingKey("https://boards.greenhouse.io/acme/jobs/8843628002?gh_jid=8843628002")).toBe("https://boards.greenhouse.io/acme/jobs/8843628002");
    expect(postingKey("https://x.co/careers?utm=1")).toBe("https://x.co/careers");
  });

  it("no longer collapses a board's jobs into one duplicate", () => {
    const { survivors, stats } = prefilterAndRank(
      [mk({ title: "Staff Product Manager, AI" }), mk({ title: "Staff Product Manager, Agents" })],
      profile,
      new Set(),
      [],
    );
    expect(stats.gates.duplicate_url.removed).toBe(0);
    expect(survivors).toHaveLength(2);
  });
});

describe("Ashby URLs fold case (2026-12-07: /acme/ became /Acme/)", () => {
  it("is one key for both spellings", () => {
    expect(postingKey("https://jobs.ashbyhq.com/Acme/0a1b2c3d-1111-4222-8333-944455556666")).toBe(
      postingKey("https://jobs.ashbyhq.com/acme/0a1b2c3d-1111-4222-8333-944455556666"),
    );
    expect(postingKey("https://boards.greenhouse.io/Acme/jobs/1")).toBe("https://boards.greenhouse.io/Acme/jobs/1");
  });

  it("merges the two ledger entries and keeps the shortlist mark", () => {
    const base = { company: "Acme", title: "Staff Product Manager", location: "Remote - US", disposition: "dropped" as const };
    const previous: SeenLedger = {
      "https://jobs.ashbyhq.com/acme/0a1b2c3d": { ...base, url: "https://jobs.ashbyhq.com/acme/0a1b2c3d", first_seen: "2026-10-21T20:33:03Z", last_seen: "2026-10-28T21:37:32Z", age_at_first_sight: 0, ever_shortlisted: true, vanished_at: "2026-10-29T17:36:02Z", last_lane: "daily" },
      "https://jobs.ashbyhq.com/Acme/0a1b2c3d": { ...base, url: "https://jobs.ashbyhq.com/Acme/0a1b2c3d", first_seen: "2026-11-09T22:08:39Z", last_seen: "2026-11-16T21:46:49Z", age_at_first_sight: 19, last_lane: "deep" },
    };
    const { ledger } = updateSeenLedger({ previous, survivors: [], stretch: [], ranAt: "2026-12-07T12:00:00Z", lane: "deep", actionedUrls: new Set() });
    expect(Object.keys(ledger)).toEqual(["https://jobs.ashbyhq.com/acme/0a1b2c3d"]);
    expect(ledger["https://jobs.ashbyhq.com/acme/0a1b2c3d"]).toMatchObject({ first_seen: "2026-10-21T20:33:03Z", age_at_first_sight: 0, ever_shortlisted: true, vanished_at: undefined });
  });
});

describe("held_back: shortlisted roles the board's size did not hold", () => {
  it("lists them, best band first, instead of leaving them only in the dropped pile", async () => {
    const { runSourcingSweep } = await import("@kairos/engine/sourcing/sweep");
    const postings = Array.from({ length: 30 }, (_, i) =>
      mk({ company: `Co${i}`, slug: `co${i}`, title: `Staff Product Manager ${i}`, url: `https://x.co/${i}`, posted_at: "2026-12-05T00:00:00Z", age_days: 2, refreshed_at: undefined, refreshed_age_days: undefined }),
    );
    const result = await runSourcingSweep({
      registry: [],
      fetched: { postings, stats: { boards_ok: 1, boards_gone: 0, boards_failed: 0, rate_limited: 0, failures_by_ats: {} }, boards: 1 },
      profile,
      seenUrls: new Set(),
      knownApplications: [],
      profileSummary: "",
      // Every one shortlisted; the last one COMPETITIVE, the rest STRONG.
      triage: async (prompt) =>
        JSON.stringify([...prompt.matchAll(/^- url: (\S+)$/gm)].map((m) => ({ url: m[1], verdict: "SHORTLIST", guess_band: m[1].endsWith("/29") ? "COMPETITIVE" : "STRONG" }))),
    });
    expect(result.survivors).toHaveLength(25);
    expect(result.held_back).toHaveLength(5);
    expect(result.held_back!.every((p) => p.drop_reason === "below_cut")).toBe(true);
    expect(result.held_back!.at(-1)!.guess_band).toBe("COMPETITIVE");
    expect(result.dropped.filter((p) => p.drop_reason === "below_cut")).toHaveLength(5); // still in dropped for the ledger
  });
});

describe("a role shortlisted on an earlier run ranks higher", () => {
  it("adds the boost and says why", () => {
    const old = mk({ title: "Staff Product Manager", url: "https://jobs.ashbyhq.com/Acme/0a1b2c3d", refreshed_at: undefined, refreshed_age_days: undefined, age_days: 47 });
    const plain = prefilterAndRank([old], profile, new Set(), [], { deepScan: true }).survivors[0];
    const boosted = prefilterAndRank([old], profile, new Set(), [], { deepScan: true, shortlistedBefore: new Set([postingKey("https://jobs.ashbyhq.com/acme/0a1b2c3d")]) }).survivors[0];
    expect(boosted.rank_score - plain.rank_score).toBe(16);
    expect(boosted.reasons).toContain("shortlisted on an earlier run");
  });
});
