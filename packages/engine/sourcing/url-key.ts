/**
 * The one identity key for a posting URL, shared by the filter's seen check,
 * the backlog, the seen-ledger and the sweep's live set.
 *
 * Query strings are dropped, except a Greenhouse gh_jid the path lacks (below). Workday and SmartRecruiters URLs are also folded
 * to lower case, because those ATSes ignore case in the parts that vary: the
 * Workday site name ("Acme_Careers_External" = "acme_careers_external") and the
 * SmartRecruiters company id. Found 2026-11-06: a run on the committed seed
 * registry (lowercase site names) produced lowercase Workday URLs while the
 * ledger held the harvested spelling, so the same open postings were reported
 * as vanished and could slip past the applied/dismissed check. Ashby URLs fold
 * too: the board name in them is case-insensitive and the posting id is a
 * lowercase UUID. Found 2026-12-07: a board's job URLs changed from
 * /acme/<id> to /Acme/<id>; a shortlisted role under the old spelling was
 * reported as vanished, and the same role under the new one as never seen,
 * which lost its "shortlisted before" mark. Other ATSes keep their exact path
 * (Greenhouse and Lever paths are case-sensitive).
 */
export function postingKey(url: string): string {
  const base = url.split("?")[0].split("#")[0];
  if (/myworkdayjobs\.com|myworkdaysite\.com|smartrecruiters\.com|jobs\.ashbyhq\.com/i.test(base)) return base.toLowerCase();
  // A Greenhouse job on the company's own careers page can carry its id only
  // in the query ("https://northwind.example/jobs/search?gh_jid=4400001").
  // Dropping the query made every job of that board one key: found 2026-12-07,
  // all 744 postings of one board were one URL, so the sweep kept one of them as the rest's
  // "duplicate", and dismissing one such role hid every role of the board.
  // The id stays in the key when the path does not already hold it.
  const jid = url.match(/[?&#]gh_jid=(\d+)/)?.[1];
  return jid && !base.includes(jid) ? `${base}?gh_jid=${jid}` : base;
}
