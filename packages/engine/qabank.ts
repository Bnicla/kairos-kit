import type { Store } from "@kairos/engine/store/types";
import { slugify } from "@kairos/engine/applications";

/**
 * Q&A bank — reusable answers to application questions ("Why this company?",
 * "Describe a time you led through conflict"). Canonical-question indexing lets
 * Kairos surface a prior answer when a similar question appears on a new ad, so
 * answers sharpen over time instead of being rewritten from scratch.
 */

export interface QAEntry {
  slug: string;
  canonical_question: string;
  answer: string;
  topics: string[];
  source_app?: string;
  updated_at: string;
  /** "interview": an answer given aloud in an interview, kept after a debrief. Absent for a written answer to a form. */
  kind?: "interview";
}

/** The topic every answer given in an interview carries, so that a search shows what kind of answer it is. */
export const INTERVIEW_TOPIC = "interview";

interface QAIndex {
  entries: { slug: string; canonical_question: string; topics: string[]; updated_at: string }[];
}

const DIR = "qa-bank";
const INDEX = [DIR, "_index.json"];

const STOP = new Set(["the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "your", "you", "why", "what", "how", "do", "does", "is", "are", "with", "at", "this", "that", "describe", "tell", "us", "me", "about"]);
function tokens(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => t.length > 2 && !STOP.has(t));
}

export async function loadQAIndex(store: Store): Promise<QAIndex> {
  return (await store.readJson<QAIndex>(INDEX)) ?? { entries: [] };
}

export async function readQA(store: Store, slug: string): Promise<QAEntry | null> {
  const raw = await store.readFile([DIR, `q-${slug}.md`]);
  if (!raw) return null;
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^(\w+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
  }
  return {
    slug,
    canonical_question: fm.canonical_question ?? "",
    answer: m[2].trim(),
    topics: fm.topics ? fm.topics.split(",").map((t) => t.trim()).filter(Boolean) : [],
    source_app: fm.source_app,
    updated_at: fm.updated_at ?? "",
    ...(fm.kind === "interview" ? { kind: "interview" as const } : {}),
  };
}

export async function upsertQA(
  store: Store,
  input: { canonical_question: string; answer: string; topics?: string[]; source_app?: string; at: string; kind?: "interview" },
): Promise<QAEntry> {
  // An answer given aloud has its own entry: the same question answered in writing on a form keeps its written answer.
  const spoken = input.kind === "interview";
  const slug = spoken ? `interview-${slugify(input.canonical_question)}` : slugify(input.canonical_question);
  const topics = spoken && !(input.topics ?? []).includes(INTERVIEW_TOPIC) ? [...(input.topics ?? []), INTERVIEW_TOPIC] : (input.topics ?? []);
  const body = [
    "---",
    `canonical_question: ${JSON.stringify(input.canonical_question)}`,
    `topics: ${topics.join(", ")}`,
    input.source_app ? `source_app: ${input.source_app}` : null,
    spoken ? "kind: interview" : null,
    `updated_at: ${input.at}`,
    "---",
    "",
    input.answer.trim(),
    "",
  ].filter((l) => l !== null).join("\n");
  await store.writeFile([DIR, `q-${slug}.md`], body);

  const idx = await loadQAIndex(store);
  const entry = { slug, canonical_question: input.canonical_question, topics, updated_at: input.at };
  const i = idx.entries.findIndex((e) => e.slug === slug);
  if (i === -1) idx.entries.push(entry);
  else idx.entries[i] = entry;
  await store.writeJson(INDEX, idx);

  return { ...entry, answer: input.answer.trim(), source_app: input.source_app, ...(spoken ? { kind: "interview" as const } : {}) };
}

/** Rank stored answers by token/topic overlap with a new question. */
/**
 * IDF-weighted lexical ranking over bank entries (BM25-lite). Deliberately NOT
 * embeddings: the bank is dozens of entries, this is deterministic, offline,
 * free, and testable to exhaustion — rare shared terms ("relocation",
 * "clearance") dominate, common filler doesn't. Pure function so the retrieval
 * quality is CI-evaluable (tests/qa-retrieval.test.ts).
 */
export function rankQAEntries<E extends { canonical_question: string; topics: string[] }>(
  query: string,
  entries: E[],
  limit = 12,
): { entry: E; score: number }[] {
  const q = new Set(tokens(query));
  if (q.size === 0 || entries.length === 0) return [];
  const entryTokens = entries.map((e) => new Set([...tokens(e.canonical_question), ...e.topics.flatMap(tokens)]));
  const df = new Map<string, number>();
  for (const set of entryTokens) for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = (t: string) => Math.log(1 + entries.length / (df.get(t) ?? entries.length));
  // Stem-blind: "relocating" must match "relocate"/"relocation". English
  // inflections diverge before the suffix, so containment is not enough —
  // measure the shared prefix and require it to cover most of the shorter
  // token (≥6 chars and ≥75%): relocate/relocating share 7 ✓, role/roles
  // stays exact-only (short words are too collision-prone to stem).
  const sharedPrefix = (a: string, b: string): number => {
    let i = 0;
    const n = Math.min(a.length, b.length);
    while (i < n && a[i] === b[i]) i++;
    return i;
  };
  const matches = (t: string, set: Set<string>): string | null => {
    if (set.has(t)) return t;
    for (const e of set) {
      const p = sharedPrefix(t, e);
      if (p >= 6 && p >= Math.min(t.length, e.length) * 0.75) return e;
    }
    return null;
  };
  return entries
    .map((e, i) => {
      let score = 0;
      for (const t of q) {
        const hit = matches(t, entryTokens[i]);
        if (hit) score += idf(hit);
      }
      return { entry: e, score: score / Math.sqrt(entryTokens[i].size || 1) };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export async function searchQA(
  store: Store,
  question: string,
  limit = 3,
): Promise<{ slug: string; canonical_question: string; answer: string; topics: string[]; score: number }[]> {
  const idx = await loadQAIndex(store);
  const q = new Set(tokens(question));
  if (q.size === 0) return [];
  const scored = idx.entries
    .map((e) => {
      const cand = new Set([...tokens(e.canonical_question), ...e.topics.flatMap(tokens)]);
      let overlap = 0;
      for (const t of q) if (cand.has(t)) overlap++;
      return { entry: e, score: overlap / q.size };
    })
    .filter((s) => s.score > 0.15)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const out = [];
  for (const s of scored) {
    const full = await readQA(store, s.entry.slug);
    if (full) out.push({ slug: full.slug, canonical_question: full.canonical_question, answer: full.answer, topics: full.topics, score: Number(s.score.toFixed(2)) });
  }
  return out;
}
