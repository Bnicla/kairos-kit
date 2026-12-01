/**
 * Interview debrief. After an interview the person gives their own account of
 * it; the Interview Coach turns it into one structured debrief and this file
 * keeps it with the application.
 *
 * This version takes text only. Nothing here records, listens or joins a
 * meeting, and the account itself is never passed in: only the debrief drawn
 * from it.
 *
 * For one interview, three files in the application's folder:
 *   - `debrief-<slot>.json`: the debrief as saved, with the numbers check. The source of the two others.
 *   - `call-notes-<slot>.md`: who was met, what they asked and what was answered, what they said, the next step.
 *   - `debrief-<slot>.md`: the feedback.
 * `<slot>` is the interview's date (YYYY-MM-DD). A second interview of another
 * round on the same day, or a day whose call notes the person wrote by hand,
 * takes `<date>-round-<n>`: a file Kairos did not write is never replaced.
 *
 * This file holds:
 *   - the evidence for the debrief (`debriefEvidence`);
 *   - the numbers check (`numbersSaid`): every number in an answer against the metrics register and the knowledge base;
 *   - the two renderings (`renderCallNotes`, `renderFeedback`), pure;
 *   - the save (`saveDebrief`), which changes nothing but those three files;
 *   - what earlier interviews left (`interviewNotes`) and the preparation on file (`preparationOnFile`).
 *
 * Nothing here writes to the knowledge base or to the board. A fact enters
 * the knowledge base through save_confirmed_fact, on the person's yes; the
 * timeline and the round go through set_application_status.
 */
import { STATUS_META, readMeta, readScoreReport, readSnapshot, type ApplicationMeta, type ApplicationStatus } from "./applications";
import { serializeExperience, stripUnverified } from "./kb/experience";
import { loadEducation, loadExperiences } from "./kb/store";
import { registerEntries } from "./metrics-register";
import { DEBRIEF_SYSTEM_PROMPT, buildDebriefUserMessage } from "./prompts/debrief";
import { loadQAIndex } from "./qabank";
import { allowedMetricStatuses, readProfileSettings } from "./settings";
import type { Store } from "./store/types";
import { saidNumbers, type SaidNumber } from "./tools/checks";
import { profileAsEvidence, snapshotBody } from "./tools/ops";
import type { ScoreReport } from "./types";

// --- Types -------------------------------------------------------------------

export type DebriefSource = "own_account" | "notes" | "transcript";
export const DEBRIEF_SOURCES: DebriefSource[] = ["own_account", "notes", "transcript"];

export interface DebriefQuestion {
  question: string;
  asked_by?: string;
  /** The person's answer as their account gives it. */
  answer_given: string;
  follow_ups?: { question: string; answer_given: string }[];
}

export interface DebriefFeedback {
  went_well?: string[];
  prepared_used?: string[];
  prepared_not_used?: string[];
  long_answers?: string[];
  vague_follow_ups?: string[];
  /** What the Interview Coach saw about numbers that the check in code cannot see. */
  numbers?: string[];
  /** What the account does not let anyone judge. */
  not_shown?: string[];
}

/** What the Interview Coach hands to the save. */
export interface Debrief {
  /** The day of the interview, YYYY-MM-DD. */
  date: string;
  /** 1 recruiter screen, 2 hiring manager, 3 on-site: the same scale as the application's interview_round. */
  round: number;
  round_label: string;
  format?: string;
  source: DebriefSource;
  people: { name: string; role?: string }[];
  questions: DebriefQuestion[];
  they_said?: { role?: string[]; team?: string[]; process?: string[]; pay?: string[]; company?: string[]; other?: string[] };
  next_step?: string;
  feedback?: DebriefFeedback;
  /** Things the person said about their own work that the knowledge base does not hold. Proposals: none is saved here. */
  said_not_in_knowledge_base?: { said: string; in_answer_to?: string; experience?: string; section?: string }[];
  for_next_round?: string[];
}

/** One number the person said, with the question it was said in answer to. */
export interface NumberSaid extends SaidNumber {
  in_answer_to: string;
}

/** The debrief as kept in `debrief-<slot>.json`. */
export interface StoredDebrief extends Debrief {
  version: 1;
  saved_at: string;
  /** Every number found in the answers, with where it stands. */
  numbers_said: NumberSaid[];
  /** The preparation files that were in the folder when the debrief was saved. */
  preparation_on_file: string[];
}

// --- Files in the application's folder ---------------------------------------

const folder = (appId: string) => ["applications", appId];
const CALL_NOTES = /^call-notes-.+\.md$/;
const FEEDBACK = /^debrief-.+\.md$/;
/** A brief, a preparation note or a one-glance card, by its name. The debrief's own files are not preparation. */
const PREPARATION = /(?:brief|prep|crib)/i;

const PER_FILE_CHARS = 12_000;
const ALL_FILES_CHARS = 40_000;

/** The text of an HTML card: no styles, no scripts, no tags. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n\s*/g, "\n")
    .trim();
}

async function readNotes(store: Pick<Store, "listFiles" | "readFile">, appId: string, wanted: (name: string) => boolean): Promise<{ file: string; text: string }[]> {
  const names = (await store.listFiles(folder(appId))).map((f) => f.name).filter(wanted).sort();
  const out: { file: string; text: string }[] = [];
  let room = ALL_FILES_CHARS;
  for (const name of names) {
    const raw = await store.readFile([...folder(appId), name]);
    if (!raw?.trim()) continue;
    const text = name.endsWith(".html") ? htmlToText(raw) : raw.trim();
    const limit = Math.min(PER_FILE_CHARS, room);
    if (limit <= 0) {
      out.push({ file: name, text: "(not shown: the notes before it fill the room there is)" });
      continue;
    }
    out.push({ file: name, text: text.length > limit ? `${text.slice(0, limit)}\n(cut here: the file is longer)` : text });
    room -= Math.min(text.length, limit);
  }
  return out;
}

/** The call notes and the feedback of the interviews already held for this application, oldest first. */
export function interviewNotes(store: Pick<Store, "listFiles" | "readFile">, appId: string): Promise<{ file: string; text: string }[]> {
  return readNotes(store, appId, (n) => CALL_NOTES.test(n) || FEEDBACK.test(n));
}

/** The briefs, preparation notes and one-glance cards in the application's folder, as text. */
export function preparationOnFile(store: Pick<Store, "listFiles" | "readFile">, appId: string): Promise<{ file: string; text: string }[]> {
  return readNotes(store, appId, (n) => /\.(?:md|html)$/.test(n) && PREPARATION.test(n) && !CALL_NOTES.test(n) && !/^debrief-/.test(n));
}

// --- The preparation brief ---------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = (s: string): boolean => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Keep the Interview Coach's brief with the application, as `prep-brief-<date>.md`, so that the debrief of
 * the interview has something to measure against. A brief saved again on the same day replaces that day's.
 */
export async function savePrepBrief(store: Store, appId: string, brief: string, date = today()): Promise<{ file: string; replaced: boolean }> {
  const meta = await readMeta(store, appId);
  if (!meta) throw new Error(`Application not found: ${appId}`);
  if (!isDate(date)) throw new Error(`The date must be written YYYY-MM-DD; got "${date}".`);
  if (!brief.trim()) throw new Error("The brief is empty. Nothing was saved.");
  const file = `prep-brief-${date}.md`;
  const was = await store.readFile([...folder(appId), file]);
  await store.writeFile([...folder(appId), file], `${brief.trim()}\n`);
  return { file, replaced: was !== null };
}

// --- Evidence ----------------------------------------------------------------

export interface DebriefEvidence {
  meta: ApplicationMeta;
  snapshot: string | null;
  system_prompt: string;
  user_message: string;
  /** Names of the preparation files handed over; empty when there is none. */
  preparation: string[];
  /** Names of the earlier interviews' notes handed over. */
  earlier_rounds: string[];
}

interface StarStoriesFile {
  themes?: { theme?: string; stories?: { story?: string; source?: string }[] }[];
}

/** Everything the debrief of one interview is measured against. Reads only. */
export async function debriefEvidence(store: Store, appId: string): Promise<DebriefEvidence> {
  const meta = await readMeta(store, appId);
  if (!meta) throw new Error(`Application not found: ${appId}`);
  const [snapshot, report, preparation, earlier, registerRaw, experiences, stories, qaIndex, profileRaw] = await Promise.all([
    readSnapshot(store, appId),
    readScoreReport<ScoreReport>(store, appId),
    preparationOnFile(store, appId),
    interviewNotes(store, appId),
    store.readFile(["knowledge-base", "metrics-register.md"]),
    loadExperiences(store),
    store.readJson<StarStoriesFile>(["knowledge-base", "star-stories.json"]).catch(() => null),
    loadQAIndex(store),
    store.readFile(["profile.md"]),
  ]);
  const user_message = buildDebriefUserMessage({
    company: meta.company,
    title: meta.role,
    status: meta.status,
    interviewRound: meta.interview_round,
    timeline: meta.status_history ?? [],
    jobText: snapshotBody(snapshot),
    gaps: report?.gaps ?? [],
    preparation,
    earlierRounds: earlier,
    register: registerRaw ? registerEntries(registerRaw).map((e) => ({ section: e.section, name: e.name, status: e.status })) : [],
    allowedStatuses: allowedMetricStatuses(readProfileSettings(profileRaw)),
    experiences,
    stories: (stories?.themes ?? []).flatMap((t) => (t.stories ?? []).filter((s) => s.story).map((s) => ({ theme: t.theme ?? "", story: s.story as string, ...(s.source ? { source: s.source } : {}) }))),
    bankedQuestions: qaIndex.entries.map((e) => ({ question: e.canonical_question, topics: e.topics })),
    today: today(),
  });
  return {
    meta,
    snapshot,
    system_prompt: DEBRIEF_SYSTEM_PROMPT,
    user_message,
    preparation: preparation.map((p) => p.file),
    earlier_rounds: earlier.map((p) => p.file),
  };
}

// --- The numbers check -------------------------------------------------------

/**
 * Every number in the answers the person gave, once each, with the question it was said in answer to and
 * where it stands: allowed by the metrics register, withheld by it, absent from it, or absent from the
 * knowledge base as well.
 */
export function numbersSaid(questions: DebriefQuestion[], registerRaw: string | null, knowledgeBase: string, allowed: Parameters<typeof saidNumbers>[3]): NumberSaid[] {
  const out: NumberSaid[] = [];
  const seen = new Set<string>();
  const take = (question: string, answer: string) => {
    for (const n of saidNumbers(answer, registerRaw, knowledgeBase, allowed)) {
      const key = n.number.toLowerCase().replace(/[,\s]/g, "");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...n, in_answer_to: question });
    }
  };
  for (const q of questions) {
    take(q.question, q.answer_given);
    for (const f of q.follow_ups ?? []) take(f.question, f.answer_given);
  }
  return out;
}

/** One number that the register does not let through, as a sentence to the person. */
export function sayNumber(n: NumberSaid): string {
  const where = `"${n.number}", in answer to "${oneLine(n.in_answer_to)}"`;
  if (n.standing === "withheld") return `${where}: your metrics register holds it as ${n.status} ("${n.entry}").`;
  if (n.standing === "not_in_register") return `${where}: it is in your knowledge base, and your metrics register has no entry for it.`;
  return `${where}: it is not in your knowledge base.`;
}

// --- Rendering ---------------------------------------------------------------

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const items = (list: string[] | undefined) => (list ?? []).map(oneLine).filter(Boolean);
const bullets = (list: string[]) => list.map((l) => `- ${l}`);
const SOURCE_SAYS: Record<DebriefSource, string> = {
  own_account: "your own account of the interview",
  notes: "your notes of the interview",
  transcript: "a transcript you provided",
};

function title(d: Debrief): string {
  const names = d.people.map((p) => oneLine(p.name)).filter(Boolean).join(", ");
  return `${oneLine(d.round_label)}, ${d.date}${names ? `: ${names}` : ""}`;
}

/** The call notes: the factual account. */
export function renderCallNotes(d: Debrief): string {
  const out: string[] = [`# ${title(d)}`, ""];
  out.push(`Written by Kairos from ${SOURCE_SAYS[d.source]}.${d.format?.trim() ? ` ${capital(oneLine(d.format))}.` : ""}`.replace(/\.\.$/, "."), "");
  if (d.people.length) {
    out.push("## Who you met", "", ...bullets(d.people.map((p) => (p.role ? `${oneLine(p.name)}, ${oneLine(p.role)}` : oneLine(p.name)))), "");
  }
  if (d.questions.length) {
    out.push("## What they asked", "");
    d.questions.forEach((q, i) => {
      // Nested bullets, not continuation lines: a markdown reader joins a continuation line to the question.
      out.push(`${i + 1}. **${oneLine(q.question)}**${q.asked_by ? ` (${oneLine(q.asked_by)})` : ""}`, `   - Your answer: ${oneLine(q.answer_given)}`);
      for (const f of q.follow_ups ?? []) out.push(`   - Follow-up: ${oneLine(f.question)}`, `     - Your answer: ${oneLine(f.answer_given)}`);
    });
    out.push("");
  }
  const said: [string, string[] | undefined][] = [
    ["The role", d.they_said?.role],
    ["The team", d.they_said?.team],
    ["The process", d.they_said?.process],
    ["Pay", d.they_said?.pay],
    ["The company", d.they_said?.company],
    ["Other", d.they_said?.other],
  ];
  const saidParts = said.filter(([, list]) => items(list).length);
  if (saidParts.length) {
    out.push("## What they said", "");
    for (const [heading, list] of saidParts) out.push(`### ${heading}`, "", ...bullets(items(list)), "");
  }
  if (d.next_step?.trim()) out.push("## Next step", "", oneLine(d.next_step), "");
  if (items(d.for_next_round).length) out.push("## For the next round", "", ...bullets(items(d.for_next_round)), "");
  return `${out.join("\n").trimEnd()}\n`;
}

/** The feedback: plain sentences under plain headings, with the numbers check done in code. */
export function renderFeedback(d: Debrief, numbers: NumberSaid[], preparation: string[]): string {
  const f = d.feedback ?? {};
  const out: string[] = [`# Feedback: ${oneLine(d.round_label)}, ${d.date}`, ""];
  out.push(`From ${SOURCE_SAYS[d.source]}.`);
  out.push(preparation.length ? `Measured against the preparation on file: ${preparation.join(", ")}.` : "No preparation is on file for this application, so nothing here compares the interview with a plan.", "");
  const part = (heading: string, list: string[]) => {
    if (list.length) out.push(`## ${heading}`, "", ...bullets(list), "");
  };
  part("What went well", items(f.went_well));
  part("Prepared points you used", items(f.prepared_used));
  part("Prepared points you did not use", items(f.prepared_not_used));
  part("Answers that ran long", items(f.long_answers));
  part("Follow-up questions that got a vague answer", items(f.vague_follow_ups));
  const flagged = numbers.filter((n) => n.standing !== "allowed");
  const fine = numbers.length - flagged.length;
  const numberLines = [...flagged.map(sayNumber), ...items(f.numbers)];
  if (numberLines.length || fine) {
    out.push("## Numbers you said", "");
    if (fine) out.push(`${fine} number${fine === 1 ? "" : "s"} you said ${fine === 1 ? "is" : "are"} in your metrics register with a status that lets you say ${fine === 1 ? "it" : "them"}.`, "");
    if (numberLines.length) out.push(...bullets(numberLines), "");
  }
  const proposals = (d.said_not_in_knowledge_base ?? []).filter((p) => p.said?.trim());
  if (proposals.length) {
    out.push("## Said in the interview and not in your knowledge base", "", "None of these is saved. Each is added only when you confirm it.", "");
    out.push(...bullets(proposals.map((p) => `"${oneLine(p.said)}"${p.in_answer_to ? ` (in answer to "${oneLine(p.in_answer_to)}")` : ""}`)), "");
  }
  part("What your account does not show", items(f.not_shown));
  return `${out.join("\n").trimEnd()}\n`;
}

// --- Save --------------------------------------------------------------------

export interface DebriefSaved {
  slot: string;
  /** The three files written, in the application's folder. */
  files: { call_notes: string; feedback: string; data: string };
  /** True when an earlier save of the same interview (same date and round) was replaced. */
  replaced: boolean;
  numbers_said: NumberSaid[];
  /** The numbers the register does not let through. */
  numbers_to_tell: NumberSaid[];
  preparation_on_file: string[];
  /** What to pass to set_application_status for the timeline and the board. */
  timeline: { status: ApplicationStatus; interview_round: number; note: string };
}

/**
 * Where this interview's files go. The date alone, unless that day already has an interview of another
 * round, or call notes Kairos did not write (no debrief data beside them): then `<date>-round-<n>`.
 * The same date and round as a saved debrief is that debrief again, and replaces it.
 */
async function slotFor(store: Store, appId: string, date: string, round: number): Promise<{ slot: string; replaced: boolean }> {
  const names = new Set((await store.listFiles(folder(appId))).map((f) => f.name));
  const candidates = [date, `${date}-round-${round}`, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${date}-round-${round}-${n}`)];
  for (const slot of candidates) {
    if (names.has(`debrief-${slot}.json`)) {
      const was = await store.readJson<StoredDebrief>([...folder(appId), `debrief-${slot}.json`]);
      if (was && was.date === date && was.round === round) return { slot, replaced: true };
      continue;
    }
    if (!names.has(`call-notes-${slot}.md`) && !names.has(`debrief-${slot}.md`)) return { slot, replaced: false };
  }
  throw new Error(`Too many interview notes are dated ${date} for this application. Nothing was saved.`);
}

/** Statuses that come before an interview: a debrief moves the card to interviewing. Any later status is kept. */
const beforeInterview = (s: ApplicationStatus) => STATUS_META[s].stage === "draft" || STATUS_META[s].stage === "applied";

export async function saveDebrief(store: Store, appId: string, debrief: Debrief): Promise<DebriefSaved> {
  const meta = await readMeta(store, appId);
  if (!meta) throw new Error(`Application not found: ${appId}`);
  if (!isDate(debrief.date)) throw new Error(`The interview's date must be written YYYY-MM-DD; got "${debrief.date}". Nothing was saved.`);
  const [registerRaw, experiences, education, profileRaw, preparation] = await Promise.all([
    store.readFile(["knowledge-base", "metrics-register.md"]),
    loadExperiences(store),
    loadEducation(store).catch(() => [] as string[]),
    store.readFile(["profile.md"]),
    preparationOnFile(store, appId),
  ]);
  const knowledgeBase = [...experiences.map((e) => serializeExperience(stripUnverified(e))), JSON.stringify(education), profileAsEvidence(profileRaw ?? "")].join("\n");
  const numbers = numbersSaid(debrief.questions, registerRaw, knowledgeBase, allowedMetricStatuses(readProfileSettings(profileRaw)));
  const prepFiles = preparation.map((p) => p.file);

  const { slot, replaced } = await slotFor(store, appId, debrief.date, debrief.round);
  const files = { call_notes: `call-notes-${slot}.md`, feedback: `debrief-${slot}.md`, data: `debrief-${slot}.json` };
  const stored: StoredDebrief = { version: 1, saved_at: new Date().toISOString(), ...debrief, numbers_said: numbers, preparation_on_file: prepFiles };
  // The data first: it is what marks the two other files as Kairos's own, to be replaced by a later save of the same interview.
  await store.writeJson([...folder(appId), files.data], stored);
  await store.writeFile([...folder(appId), files.call_notes], renderCallNotes(debrief));
  await store.writeFile([...folder(appId), files.feedback], renderFeedback(debrief, numbers, prepFiles));

  const names = debrief.people.map((p) => oneLine(p.name)).filter(Boolean).join(", ");
  const next = debrief.next_step?.trim() ? ` Next: ${clip(oneLine(debrief.next_step), 160)}` : "";
  return {
    slot,
    files,
    replaced,
    numbers_said: numbers,
    numbers_to_tell: numbers.filter((n) => n.standing !== "allowed"),
    preparation_on_file: prepFiles,
    timeline: {
      status: beforeInterview(meta.status) ? "interviewing" : meta.status,
      interview_round: Math.max(meta.interview_round ?? 0, debrief.round),
      note: `${oneLine(debrief.round_label)}${names ? ` with ${names}` : ""}, ${debrief.date}.${next}`.replace(/\.\.$/, "."),
    },
  };
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
