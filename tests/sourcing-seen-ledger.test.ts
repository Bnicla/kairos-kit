import { describe, expect, it } from "vitest";
import { updateSeenLedger, type SeenLedger } from "@kairos/engine/sourcing/seen-ledger";
import type { RankedPosting } from "@kairos/engine/sourcing/types";

/**
 * Seen-ledger semantics — the post-mortem-2026-09-27 audit trail. The sweep
 * must remember every posting it ever surfaced (with disposition and age at
 * first sight), report genuinely NEW roles, and alert when a previously
 * shortlisted role leaves the board un-actioned instead of vanishing silently.
 */

const posting = (url: string, over: Partial<RankedPosting> = {}): RankedPosting =>
  ({
    url,
    title: "Head of Product",
    company: "Northwind",
    location: "Remote, US",
    age_days: 3,
    rank_score: 10,
    location_fit: "match",
    reasons: [],
    ...over,
  }) as RankedPosting;

const RUN1 = "2026-09-25T12:00:00.000Z";
const RUN2 = "2026-09-26T12:00:00.000Z";

describe("updateSeenLedger", () => {
  it("records first sightings with disposition and age at first sight, reports them as new", () => {
    const { ledger, newlySurfaced } = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/a?utm=1", { age_days: 2 })],
      stretch: [posting("https://x.co/b", { title: "Director PM" })],
      alsoQualified: [posting("https://x.co/c", { title: "Principal PM", age_days: 5 })],
      dropped: [posting("https://x.co/d", { drop_reason: "triage_cut" })],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    expect(ledger["https://x.co/a"]).toMatchObject({
      disposition: "shortlisted",
      first_seen: RUN1,
      age_at_first_sight: 2,
      ever_shortlisted: true,
    });
    expect(ledger["https://x.co/b"].disposition).toBe("stretch");
    expect(ledger["https://x.co/c"].disposition).toBe("also_qualified");
    expect(ledger["https://x.co/d"]).toMatchObject({ disposition: "dropped", drop_reason: "triage_cut" });
    // Dropped roles are recorded but not celebrated as "new".
    expect(newlySurfaced.map((e) => e.url)).toEqual(["https://x.co/a?utm=1", "https://x.co/b", "https://x.co/c"]);
  });

  it("keeps first_seen and age_at_first_sight on later sightings; only new roles are reported", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/a", { age_days: 2 })],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [posting("https://x.co/a", { age_days: 3 }), posting("https://x.co/new")],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
    });
    expect(second.ledger["https://x.co/a"]).toMatchObject({
      first_seen: RUN1,
      last_seen: RUN2,
      age_at_first_sight: 2,
    });
    expect(second.newlySurfaced.map((e) => e.url)).toEqual(["https://x.co/new"]);
  });

  it("alerts once when a shortlisted role leaves the run AND the board un-actioned", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/gone")],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
      boardUrls: new Set(),
    });
    expect(second.vanishedShortlisted.map((e) => e.url)).toEqual(["https://x.co/gone"]);
    expect(second.ledger["https://x.co/gone"].vanished_at).toBe(RUN2);
    // Already alerted: the next run stays quiet.
    const third = updateSeenLedger({
      previous: second.ledger,
      survivors: [],
      stretch: [],
      ranAt: "2026-09-27T12:00:00.000Z",
      lane: "daily",
      actionedUrls: new Set(),
    });
    expect(third.vanishedShortlisted).toHaveLength(0);
  });

  it("does not alert while the role still lives on the board (backlog) or was actioned", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/carried"), posting("https://x.co/tracked")],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(["https://x.co/tracked"]),
      boardUrls: new Set(["https://x.co/carried"]),
    });
    expect(second.vanishedShortlisted).toHaveLength(0);
  });

  it("does not alert when the role's board did not answer this run (throttled or failed)", () => {
    const wd = "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/Principal-PM_JR1";
    const ash = "https://jobs.ashbyhq.com/Acme/123";
    const closed = "https://jobs.ashbyhq.com/other/456";
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting(wd), posting(ash), posting(closed)],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
      unreachedBoards: [
        { ats: "workday", slug: "acme@wd1@External" },
        { ats: "ashby", slug: "Acme" },
      ],
    });
    expect(second.vanishedShortlisted.map((e) => e.url)).toEqual([closed]);
  });

  it("does not alert when the role is still listed by its ATS but aged out of the window or was filtered", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/aged"), posting("https://x.co/closed")],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
      liveUrls: new Set(["https://x.co/aged"]),
    });
    expect(second.vanishedShortlisted.map((e) => e.url)).toEqual(["https://x.co/closed"]);
  });

  it("a re-sighting clears the vanished flag (posting reopened or refetched)", () => {
    const previous: SeenLedger = {
      "https://x.co/back": {
        company: "X",
        title: "Head of Product",
        location: "Remote",
        url: "https://x.co/back",
        first_seen: RUN1,
        last_seen: RUN1,
        age_at_first_sight: 1,
        disposition: "shortlisted",
        ever_shortlisted: true,
        vanished_at: RUN1,
      },
    };
    const { ledger } = updateSeenLedger({
      previous,
      survivors: [posting("https://x.co/back")],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
    });
    expect(ledger["https://x.co/back"].vanished_at).toBeUndefined();
    expect(ledger["https://x.co/back"].ever_shortlisted).toBe(true);
  });

  it("deep lane records sightings but never raises vanish alerts (different universe)", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/daily")],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const deep = updateSeenLedger({
      previous: first.ledger,
      survivors: [posting("https://x.co/old-role", { age_days: 46 })],
      stretch: [],
      ranAt: RUN2,
      lane: "deep",
      actionedUrls: new Set(),
      boardUrls: new Set(),
    });
    expect(deep.vanishedShortlisted).toHaveLength(0);
    expect(deep.ledger["https://x.co/old-role"]).toMatchObject({ last_lane: "deep", age_at_first_sight: 46 });
    // The daily role is untouched, not marked vanished by the deep pass.
    expect(deep.ledger["https://x.co/daily"].vanished_at).toBeUndefined();
  });

  it("a deep-lane shortlisted role does not 'vanish' on the next daily run (outside its window)", () => {
    const deep = updateSeenLedger({
      previous: {},
      survivors: [posting("https://x.co/old-role", { age_days: 46 })],
      stretch: [],
      ranAt: RUN1,
      lane: "deep",
      actionedUrls: new Set(),
    });
    const daily = updateSeenLedger({
      previous: deep.ledger,
      survivors: [],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
      boardUrls: new Set(),
    });
    expect(daily.vanishedShortlisted).toHaveLength(0);
    expect(daily.ledger["https://x.co/old-role"].vanished_at).toBeUndefined();
  });
});

describe("posting identity across Workday site-name spellings (2026-11-06)", () => {
  const UPPER = "https://acme.wd5.myworkdayjobs.com/en-US/Acme_Careers_External/job/Remote-USA/Principal-PM_R000001-1";
  const LOWER = "https://acme.wd5.myworkdayjobs.com/en-US/acme_careers_external/job/Remote-USA/Principal-PM_R000001-1";

  it("postingKey folds case for Workday, SmartRecruiters and Ashby only", async () => {
    const { postingKey } = await import("@kairos/engine/sourcing/url-key");
    expect(postingKey(UPPER)).toBe(postingKey(LOWER));
    expect(postingKey("https://jobs.smartrecruiters.com/Canva/123?x=1")).toBe(postingKey("https://jobs.smartrecruiters.com/canva/123"));
    // Ashby board names fold and its ids are lowercase UUIDs (checked 2026-12-07: /ashby/, /Ashby/ and /ASHBY/ all answer).
    expect(postingKey("https://jobs.ashbyhq.com/Acme/AbC?src=1")).toBe("https://jobs.ashbyhq.com/acme/abc");
    // Greenhouse paths are case-sensitive: left exact.
    expect(postingKey("https://boards.greenhouse.io/Acme/jobs/1?src=1")).toBe("https://boards.greenhouse.io/Acme/jobs/1");
  });

  it("a shortlisted Workday role seen again under the other spelling is neither new nor vanished", () => {
    const first = updateSeenLedger({
      previous: {},
      survivors: [posting(UPPER, { age_days: 1 })],
      stretch: [],
      ranAt: RUN1,
      lane: "daily",
      actionedUrls: new Set(),
    });
    const second = updateSeenLedger({
      previous: first.ledger,
      survivors: [posting(LOWER, { age_days: 2 })],
      stretch: [],
      ranAt: RUN2,
      lane: "daily",
      actionedUrls: new Set(),
    });
    expect(second.newlySurfaced).toEqual([]);
    expect(second.vanishedShortlisted).toEqual([]);
    expect(Object.keys(second.ledger)).toHaveLength(1);
    expect(Object.values(second.ledger)[0]).toMatchObject({ first_seen: RUN1, last_seen: RUN2, age_at_first_sight: 1 });
  });

  it("merges a stored ledger holding both spellings, clearing a vanished mark the other copy disproves", () => {
    const previous: SeenLedger = {
      [UPPER]: {
        company: "Acme", title: "Principal PM", location: "Remote-USA", url: UPPER,
        first_seen: RUN1, last_seen: RUN1, age_at_first_sight: 1, disposition: "shortlisted",
        ever_shortlisted: true, vanished_at: RUN2, last_lane: "daily",
      },
      [LOWER]: {
        company: "Acme", title: "Principal PM", location: "Remote-USA", url: LOWER,
        first_seen: RUN2, last_seen: RUN2, age_at_first_sight: 2, disposition: "shortlisted",
        last_lane: "daily",
      },
    };
    const { ledger, vanishedShortlisted } = updateSeenLedger({
      previous,
      survivors: [],
      stretch: [],
      ranAt: "2026-09-27T12:00:00.000Z",
      lane: "daily",
      actionedUrls: new Set(),
      liveUrls: new Set([LOWER.toLowerCase()]),
    });
    expect(Object.keys(ledger)).toHaveLength(1);
    expect(Object.values(ledger)[0]).toMatchObject({ first_seen: RUN1, age_at_first_sight: 1, ever_shortlisted: true });
    expect(Object.values(ledger)[0].vanished_at).toBeUndefined();
    expect(vanishedShortlisted).toEqual([]);
  });
});

describe("updateSeenLedger called again after a save that stopped before it answered (lastWholeRunAt)", () => {
  const RUN3 = "2026-09-27T12:00:00.000Z";
  const base = { stretch: [], lane: "daily" as const, actionedUrls: new Set<string>() };

  it("an entry first written after the last run saved whole counts as new again; one written by a whole run does not", () => {
    // RUN1 was saved whole. RUN2 wrote the ledger and stopped: b is in the ledger, and no answer showed it.
    const whole = updateSeenLedger({ ...base, previous: {}, survivors: [posting("https://x.co/a", { age_days: 1 })], ranAt: RUN1 });
    const stopped = updateSeenLedger({ ...base, previous: whole.ledger, survivors: [posting("https://x.co/a"), posting("https://x.co/b", { age_days: 3 })], ranAt: RUN2, lastWholeRunAt: RUN1 });
    expect(stopped.newlySurfaced.map((e) => e.url)).toEqual(["https://x.co/b"]);
    const again = updateSeenLedger({ ...base, previous: stopped.ledger, survivors: [posting("https://x.co/a"), posting("https://x.co/b", { age_days: 4 })], ranAt: RUN3, lastWholeRunAt: RUN1 });
    expect(again.newlySurfaced.map((e) => e.url)).toEqual(["https://x.co/b"]);
    // The first sight stays the stopped run's: the day and the age are not counted from the second call.
    expect(again.ledger["https://x.co/b"]).toMatchObject({ first_seen: RUN2, last_seen: RUN3, age_at_first_sight: 3 });
    // Once that run is saved whole, the role is known.
    const next = updateSeenLedger({ ...base, previous: again.ledger, survivors: [posting("https://x.co/b")], ranAt: "2026-09-28T12:00:00.000Z", lastWholeRunAt: RUN3 });
    expect(next.newlySurfaced).toEqual([]);
  });

  it("with no run ever saved whole (null), every entry of the ledger is from a stopped run; left out, an entry is never new (the sweeps on a computer)", () => {
    const stopped = updateSeenLedger({ ...base, previous: {}, survivors: [posting("https://x.co/a")], dropped: [posting("https://x.co/d", { drop_reason: "triage_cut" })], ranAt: RUN1, lastWholeRunAt: null });
    const again = updateSeenLedger({ ...base, previous: stopped.ledger, survivors: [posting("https://x.co/a")], dropped: [posting("https://x.co/d", { drop_reason: "triage_cut" })], ranAt: RUN2, lastWholeRunAt: null });
    // A dropped role is not new, stopped run or not.
    expect(again.newlySurfaced.map((e) => e.url)).toEqual(["https://x.co/a"]);
    const asBefore = updateSeenLedger({ ...base, previous: stopped.ledger, survivors: [posting("https://x.co/a")], ranAt: RUN2 });
    expect(asBefore.newlySurfaced).toEqual([]);
  });

  it("a shortlisted role marked vanished by a run that stopped is reported again, with the day it was marked; a mark from a whole run is not", () => {
    const whole = updateSeenLedger({ ...base, previous: {}, survivors: [posting("https://x.co/a"), posting("https://x.co/b")], ranAt: RUN1 });
    const stopped = updateSeenLedger({ ...base, previous: whole.ledger, survivors: [posting("https://x.co/b")], ranAt: RUN2, lastWholeRunAt: RUN1 });
    expect(stopped.vanishedShortlisted.map((e) => e.url)).toEqual(["https://x.co/a"]);
    const again = updateSeenLedger({ ...base, previous: stopped.ledger, survivors: [posting("https://x.co/b")], ranAt: RUN3, lastWholeRunAt: RUN1 });
    expect(again.vanishedShortlisted.map((e) => e.url)).toEqual(["https://x.co/a"]);
    expect(again.ledger["https://x.co/a"].vanished_at).toBe(RUN2);
    // The role is back on the list at the second call: it is not reported.
    const back = updateSeenLedger({ ...base, previous: stopped.ledger, survivors: [posting("https://x.co/b")], ranAt: RUN3, lastWholeRunAt: RUN1, liveUrls: new Set(["https://x.co/a"]) });
    expect(back.vanishedShortlisted).toEqual([]);
    const known = updateSeenLedger({ ...base, previous: again.ledger, survivors: [posting("https://x.co/b")], ranAt: "2026-09-28T12:00:00.000Z", lastWholeRunAt: RUN3 });
    expect(known.vanishedShortlisted).toEqual([]);
  });
});
