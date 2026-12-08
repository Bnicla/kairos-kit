/**
 * Registry harvester (spec §4): query the Common Crawl URL index (free public
 * dataset) for the fixed URL shapes of the supported ATSs, extract board slugs,
 * and write the refreshed board list to the data folder
 * ($KAIROS_HOME/sourcing/registry.json), where the sweep reads it first. The
 * tracked list (packages/engine/sourcing/registry.json) is the starting point
 * and the fallback; this script does not change it, so a refresh leaves the
 * checkout unmodified. No paid intermediaries — the only external dependency
 * is the nonprofit Common Crawl index; validation happens implicitly at sweep
 * time against the ATS feeds themselves.
 *
 *   npm -w kairos-local run harvest-registry               (only when the list in use is over 30 days old)
 *   npm -w kairos-local run harvest-registry -- --force    (harvest now)
 *   npm -w kairos-local run harvest-registry -- --pages 60 (more coverage; harvests now)
 *   npm -w kairos-local run harvest-registry -- --only bamboohr (one ATS; harvests now)
 *   npm -w kairos-local run harvest-registry -- --seed     (maintainers: rewrite the tracked list instead)
 *
 * A failed index page is retried (5xx, 429, network) with a growing pause. A
 * harvest that still has a failed page, or that covered only some ATSes
 * (--only), adds the boards it found but keeps the harvested_at of the last
 * complete harvest, records the attempt under incomplete_harvest, and exits 1.
 */
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { harvestBase, isNonPublicBoard, parseRegistry, registryKey, registryNeedsHarvest, REGISTRY_STALE_DAYS, type RegistryFile } from "@kairos/engine/sourcing/registry-loader";
import { fetchIndex, fetchPageCount, harvestDate, parseIndexPage, type PatternOutcome, type RetryOptions } from "@kairos/engine/sourcing/harvest";
import { kairosHome } from "../../local/store/local-fs";

const SEED = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/engine/sourcing/registry.json");
const TO_SEED = process.argv.includes("--seed");
const OUT = TO_SEED ? SEED : join(kairosHome(), "sourcing", "registry.json");
const MAX_PAGES_PER_PATTERN = parseInt(process.argv[process.argv.indexOf("--pages") + 1] || "24", 10) || 24;

const readJson = (p: string): unknown => {
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
};
const seed = JSON.parse(readFileSync(SEED, "utf8")) as RegistryFile;
const dataCopy = TO_SEED ? null : readJson(OUT);

// The daily scripts call this every day (or whenever the tracked file's date is
// over 30 days old, which stays true once it is). The decision is made here,
// from the harvest date of the list the sweep would use.
const ASKED = ["--force", "--seed", "--only", "--pages"].some((f) => process.argv.includes(f));
if (!ASKED && !registryNeedsHarvest(dataCopy, seed)) {
  console.log(`▸ The job-board list in use was harvested within the last ${REGISTRY_STALE_DAYS} days; nothing to do (--force harvests anyway)`);
  process.exit(0);
}

interface Pattern {
  ats: "greenhouse" | "lever" | "ashby" | "rippling" | "workday" | "smartrecruiters" | "bamboohr";
  query: string;
  extract: (url: string) => string | null;
}

/**
 * Dedupe key: the registry loader's. SmartRecruiters ids and Workday site
 * names are case-insensitive, so "Canva"/"canva" and "External"/"external"
 * are one board; the entry keeps the first spelling seen.
 */
const regKey = (ats: string, slug: string) => registryKey({ ats: ats as Pattern["ats"], slug });

const PATTERNS: Pattern[] = [
  {
    ats: "greenhouse",
    query: "boards.greenhouse.io/*",
    extract: (u) => u.match(/boards\.greenhouse\.io\/([a-z0-9]+)/i)?.[1]?.toLowerCase() ?? null,
  },
  {
    ats: "lever",
    query: "jobs.lever.co/*",
    extract: (u) => u.match(/jobs\.lever\.co\/([a-zA-Z0-9-]+)/)?.[1]?.toLowerCase() ?? null,
  },
  {
    ats: "ashby",
    query: "jobs.ashbyhq.com/*",
    extract: (u) => {
      const m = u.match(/jobs\.ashbyhq\.com\/([a-zA-Z0-9-%.]+)/)?.[1];
      if (!m || m.includes("%")) return null;
      return decodeURIComponent(m).toLowerCase();
    },
  },
  {
    ats: "rippling",
    query: "ats.rippling.com/*",
    extract: (u) => {
      const m = u.match(/ats\.rippling\.com\/([a-zA-Z0-9-]+)\//)?.[1]?.toLowerCase();
      return m && m !== "api" ? m : null;
    },
  },
  {
    ats: "workday",
    query: "*.myworkdayjobs.com",
    extract: (u) => {
      // https://{tenant}.{wdN}.myworkdayjobs.com/(<lang>/)?{site}/job/... → tenant@wdN@site
      const m = u.match(/https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:([a-z]{2}-[A-Za-z]{2})\/)?([A-Za-z0-9_-]+)(?:\/|$)/);
      if (!m) return null;
      const [, tenant, wd, , site] = m;
      if (!site || ["wday", "job", "jobs", "login"].includes(site.toLowerCase())) return null;
      return `${tenant}@${wd}@${site}`;
    },
  },
  {
    ats: "smartrecruiters",
    query: "jobs.smartrecruiters.com/*",
    extract: (u) => {
      // https://jobs.smartrecruiters.com/{CompanyIdentifier}/{postingId}-{seo-title}
      const m = u.match(/jobs\.smartrecruiters\.com\/([A-Za-z0-9]+)(?:\/|$)/)?.[1];
      if (!m || /^(oneclick-ui|sign-in|api|assets)$/i.test(m)) return null;
      return m;
    },
  },
  {
    ats: "bamboohr",
    query: "*.bamboohr.com",
    extract: (u) => {
      // https://{company}.bamboohr.com/careers(/{id}) or the older /jobs/ pages.
      const m = u.match(/^https?:\/\/([a-z0-9-]+)\.bamboohr\.com\/(?:careers|jobs)(?:\/|$|\?)/i)?.[1]?.toLowerCase();
      return m && !/^(www|app|api|help|documentation|status|partners|marketplace|resources|blog)$/.test(m) ? m : null;
    },
  },
];

// --only <ats>: harvest a single pattern (a new ATS does not need a full re-harvest).
const ONLY = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;

async function latestCrawl(): Promise<string> {
  const reply = await fetchIndex("https://index.commoncrawl.org/collinfo.json", { ...RETRY, timeoutMs: 60_000 });
  if (reply.kind !== "ok") {
    console.error(`▸ The Common Crawl index did not answer (${reply.kind === "failed" ? reply.reason : "404"}); nothing written.`);
    process.exit(1);
  }
  return (JSON.parse(reply.body) as { id: string }[])[0].id;
}

// Pause before the first retry, doubled after each; tests set it near zero.
const RETRY: RetryOptions = { baseDelayMs: Number(process.env.KAIROS_HARVEST_RETRY_BASE_MS) || undefined };

const indexUrl = (crawl: string, query: string, extra: string) =>
  `https://index.commoncrawl.org/${crawl}-index?url=${encodeURIComponent(query)}&output=json&${extra}`;

const crawl = await latestCrawl();
console.log(`▸ Using crawl ${crawl}; up to ${MAX_PAGES_PER_PATTERN} index pages per pattern`);

const registry = new Map<string, { ats: string; slug: string }>();
for (const e of harvestBase(dataCopy, seed)) registry.set(regKey(e.ats, e.slug), e);
console.log(`▸ Merging into existing registry (${registry.size} entries)`);

const outcomes: PatternOutcome[] = [];
for (const pattern of PATTERNS) {
  if (ONLY && pattern.ats !== ONLY) continue;
  const total = await fetchPageCount(indexUrl(crawl, pattern.query, "showNumPages=true"), RETRY);
  if (total === null) {
    // Without the page count the sample cannot be spread over the index; the
    // pattern counts as failed instead of as one page (before 2026-12-07).
    outcomes.push({ ats: pattern.ats, pages: 1, failed_pages: 1, new_boards: 0 });
    console.log(`  ${pattern.ats}: the index did not answer the page count; skipped, counted as failed`);
    continue;
  }
  // Sample pages evenly across the alphabetically-ordered index for coverage.
  const take = Math.min(MAX_PAGES_PER_PATTERN, total);
  const step = total / take;
  const pages = [...new Set(Array.from({ length: take }, (_, i) => Math.floor(i * step)))];
  const outcome: PatternOutcome = { ats: pattern.ats, pages: pages.length, failed_pages: 0, new_boards: 0 };
  outcomes.push(outcome);
  for (const [i, page] of pages.entries()) {
    const reply = await fetchIndex(indexUrl(crawl, pattern.query, `fl=url&page=${page}`), RETRY);
    if (reply.kind === "failed") {
      outcome.failed_pages++;
      console.log(`\n  ${pattern.ats}: page ${page} failed (${reply.reason})`);
    }
    for (const u of reply.kind === "ok" ? parseIndexPage(reply.body) : []) {
      const slug = pattern.extract(u);
      if (!slug) continue;
      const key = regKey(pattern.ats, slug);
      if (!registry.has(key)) {
        registry.set(key, { ats: pattern.ats, slug });
        outcome.new_boards++;
      }
    }
    process.stdout.write(
      `\r  ${pattern.ats}: ${outcome.new_boards} new slugs (${i + 1}/${pages.length} pages, ${outcome.failed_pages} failed, ${total} total in index)`,
    );
  }
  console.log();
}

const entries = [...registry.values()].filter((e) => !isNonPublicBoard(e)).sort((a, b) => `${a.ats}:${a.slug}`.localeCompare(`${b.ats}:${b.slug}`));
// The raw file, not parseRegistry's copy: that keeps only the date and the entries.
const previousFile = (TO_SEED || !parseRegistry(dataCopy) ? seed : dataCopy) as RegistryFile & { crawl?: string };
const { harvested_at, complete } = harvestDate({
  outcomes,
  allPatterns: !ONLY,
  previous: previousFile.harvested_at,
  now: new Date().toISOString(),
});
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(
  OUT,
  JSON.stringify(
    {
      version: 1,
      harvested_at,
      // The crawl of the last complete harvest; the boards found by an
      // incomplete one are kept, and the attempt is recorded beside it.
      crawl: complete ? crawl : previousFile.crawl ?? crawl,
      ...(complete ? {} : { incomplete_harvest: { at: new Date().toISOString(), crawl, only: ONLY ?? undefined, outcomes } }),
      entries,
    },
    null,
    1,
  ),
);
const byAts = entries.reduce<Record<string, number>>((acc, e) => ((acc[e.ats] = (acc[e.ats] ?? 0) + 1), acc), {});
console.log(`${complete ? "✓" : "⚠️ "} ${OUT}: ${entries.length} boards`, byAts);
for (const o of outcomes) console.log(`  ${o.ats.padEnd(16)} ${String(o.new_boards).padStart(5)} new · ${o.failed_pages}/${o.pages} pages failed`);
if (!complete) {
  const failed = outcomes.filter((o) => o.failed_pages > 0).map((o) => o.ats);
  console.error(
    `⚠️  Harvest incomplete${ONLY ? ` (only ${ONLY} was harvested)` : ""}${failed.length ? `; failed pages in: ${failed.join(", ")}` : ""}. ` +
      `The boards found were added, but harvested_at stays ${harvested_at ?? "unset"}, so the staleness warning stays until a complete harvest.`,
  );
  process.exitCode = ONLY && !failed.length ? 0 : 1;
}
