import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalStore } from "@/store/local-fs";
import { createApplication, readMeta } from "@kairos/engine/applications";
import { debriefEvidence, htmlToText, interviewNotes, numbersSaid, renderCallNotes, renderFeedback, saveDebrief, savePrepBrief, type Debrief } from "@kairos/engine/debrief";
import { readQA, upsertQA } from "@kairos/engine/qabank";
import { saidNumbers } from "@kairos/engine/tools/checks";

/**
 * The interview debrief, on a temporary data folder. Every person, company
 * and number is invented.
 */

const EXPERIENCE = [
  "---",
  "id: ledgerly-engineer",
  "company: Ledgerly",
  "title: Software Engineer",
  "start: '2023'",
  "end: '2025'",
  "---",
  "",
  "## Achievements",
  "- Rebuilt the month-end close job, which cut the close time by 30%. [R]",
  "- The reconciliation service processed 12,000 invoices a month. [R]",
  "- Reconciliation errors went down 45% in the first quarter. [R]",
  "- Led the migration of 9,500 customer accounts. [?]",
  "",
].join("\n");

const REGISTER = [
  "# Metrics register",
  "",
  "## Ledgerly (01-ledgerly-engineer.md, 2023-2025)",
  "",
  "**Month-end close time down 30%** — DEFENDED [C] 2026-11-01",
  "- Baseline: ten working days. After: seven.",
  "",
  "**Reconciliation errors down 45%** — PARTIAL",
  "- One quarter only; the later quarters were not measured.",
  "",
].join("\n");

const debrief = (over: Partial<Debrief> = {}): Debrief => ({
  date: "2026-11-10",
  round: 1,
  round_label: "Recruiter screen",
  format: "video call, 30 minutes",
  source: "own_account",
  people: [{ name: "Mina Dravik", role: "Talent Partner" }],
  questions: [
    {
      question: "What did you build at Ledgerly?",
      asked_by: "Mina Dravik",
      answer_given: "I rebuilt the month-end close job. It cut the close time by 30%, and reconciliation errors went down 45%.",
      follow_ups: [{ question: "How large was the system?", answer_given: "It processed 12,000 invoices a month, and it saved about $2M a year." }],
    },
    { question: "Why this role?", answer_given: "I want to work on control software that people use every day." },
  ],
  they_said: {
    role: ["The role owns the controller's test rig."],
    team: ["Six engineers, two of them new."],
    process: ["Three more interviews: the hiring manager, a pairing session, the director."],
    pay: ["The range was not given."],
  },
  next_step: "Mina sends times for the hiring manager interview this week.",
  feedback: {
    went_well: ["Your answer to \"What did you build at Ledgerly?\" gave the close-time result with its number."],
    prepared_not_used: ["The brief planned the account migration for \"Why this role?\"; your answer did not mention it."],
    vague_follow_ups: ["\"How large was the system?\" got a size and a saving, and no word on who used it."],
    not_shown: ["Your account gives your answers in summary, so it does not show which ran long."],
  },
  said_not_in_knowledge_base: [{ said: "It saved about $2M a year.", in_answer_to: "How large was the system?", experience: "01-ledgerly-engineer.md", section: "Deeper detail" }],
  for_next_round: ["Settle the yearly saving before the hiring manager interview: what was counted, and against what."],
  ...over,
});

describe("numbers a person said, against the register and the knowledge base", () => {
  it("names each number once with where it stands", () => {
    const kb = "cut the close time by 30%. processed 12,000 invoices a month. errors went down 45%.";
    const found = saidNumbers("It cut the close time by 30%, errors went down 45%. It processed 12,000 invoices, and saved $2M. Again 30%.", REGISTER, kb);
    expect(found.map((n) => [n.number, n.standing])).toEqual([
      ["30%", "allowed"],
      ["45%", "withheld"],
      ["12,000", "not_in_register"],
      ["$2M", "not_in_knowledge_base"],
    ]);
    expect(found[1]).toMatchObject({ entry: "Reconciliation errors down 45%", status: "PARTIAL" });
  });

  it("with no register, compares with the knowledge base alone", () => {
    expect(saidNumbers("30% and 70%.", null, "by 30%").map((n) => n.standing)).toEqual(["not_in_register", "not_in_knowledge_base"]);
  });

  it("keeps the question a number was said in answer to, follow-ups included", () => {
    const said = numbersSaid(debrief().questions, REGISTER, EXPERIENCE, ["DEFENDED", "SCOPE"]);
    expect(said.find((n) => n.number === "$2M")?.in_answer_to).toBe("How large was the system?");
    expect(said.find((n) => n.number === "30%")?.in_answer_to).toBe("What did you build at Ledgerly?");
  });
});

describe("the two files a debrief is rendered to", () => {
  it("call notes: who was met, what was asked and answered, what they said, the next step", () => {
    const md = renderCallNotes(debrief());
    expect(md).toContain("# Recruiter screen, 2026-11-10: Mina Dravik");
    expect(md).toContain("Written by Kairos from your own account of the interview. Video call, 30 minutes.");
    expect(md).toContain("   - Your answer: I rebuilt the month-end close job.");
    expect(md).toContain("     - Your answer: It processed 12,000 invoices a month");
    expect(md).toContain("- Mina Dravik, Talent Partner");
    expect(md).toContain("1. **What did you build at Ledgerly?** (Mina Dravik)");
    expect(md).toContain("   - Follow-up: How large was the system?");
    expect(md).toContain("### The process\n\n- Three more interviews");
    expect(md).toContain("## Next step\n\nMina sends times");
    // The feedback is not in the call notes.
    expect(md).not.toMatch(/vague|went well/i);
  });

  it("feedback: plain headings, the numbers check, and no score", () => {
    const d = debrief();
    const numbers = numbersSaid(d.questions, REGISTER, EXPERIENCE, ["DEFENDED", "SCOPE"]);
    const md = renderFeedback(d, numbers, ["prep-brief-2026-11-08.md"]);
    expect(md).toContain("Measured against the preparation on file: prep-brief-2026-11-08.md.");
    expect(md).toContain("1 number you said is in your metrics register with a status that lets you say it.");
    expect(md).toContain('- "45%", in answer to "What did you build at Ledgerly?": your metrics register holds it as PARTIAL ("Reconciliation errors down 45%").');
    expect(md).toContain('- "12,000", in answer to "How large was the system?": it is in your knowledge base, and your metrics register has no entry for it.');
    expect(md).toContain('- "$2M", in answer to "How large was the system?": it is not in your knowledge base.');
    expect(md).toContain("None of these is saved. Each is added only when you confirm it.");
    expect(md).not.toMatch(/\bscore\b|\/10|out of ten|\bgrade\b/i);
  });

  it("says so when there was no preparation, and leaves out an empty part", () => {
    const md = renderFeedback(debrief({ feedback: { went_well: ["One point."] }, said_not_in_knowledge_base: [] }), [], []);
    expect(md).toContain("No preparation is on file for this application");
    expect(md).not.toContain("## Numbers you said");
    expect(md).not.toContain("## Prepared points");
  });

  it("reads a one-glance card as text", () => {
    expect(htmlToText("<style>.a{color:red}</style><div class='box'><h2>Rails</h2><p>Lead with the close job &amp; its 30%.</p></div>")).toBe("Rails\nLead with the close job & its 30%.");
  });
});

describe("saving a debrief with its application", () => {
  const home = mkdtempSync(join(tmpdir(), "kairos-debrief-"));
  const store = new LocalStore(home);
  let appId: string;
  const inApp = (file: string) => join(home, "applications", appId, file);
  const kbFile = join(home, "knowledge-base", "experiences", "01-ledgerly-engineer.md");

  beforeAll(async () => {
    await store.writeFile(["profile.md"], "---\nname: Jordan Example\n---\n# Candidate profile\n");
    await store.writeFile(["knowledge-base", "experiences", "01-ledgerly-engineer.md"], EXPERIENCE);
    await store.writeFile(["knowledge-base", "metrics-register.md"], REGISTER);
    await store.writeJson(["knowledge-base", "star-stories.json"], { themes: [{ theme: "Ownership", stories: [{ story: "The month-end close rebuild", source: "01-ledgerly-engineer.md" }] }] });
    appId = (await createApplication(store, { company: "Northwind Robotics", role: "Controls Engineer", snapshotMarkdown: "# Controls Engineer\nBuild and test controller software.", source_url_unavailable: true })).id;
  });

  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("keeps the preparation brief with the application", async () => {
    const r = await savePrepBrief(store, appId, "# Brief\n\nLead with the close job and its 30%.", "2026-11-08");
    expect(r).toEqual({ file: "prep-brief-2026-11-08.md", replaced: false });
    expect((await savePrepBrief(store, appId, "# Brief\n\nSecond version.", "2026-11-08")).replaced).toBe(true);
    await expect(savePrepBrief(store, appId, "x", "8 November")).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("hands over the preparation, the register and the verified knowledge base, and no unverified fact", async () => {
    await store.writeFile(["applications", appId, "screen-cribcard.html"], "<div><p>Ask about the test rig.</p></div>");
    const e = await debriefEvidence(store, appId);
    expect(e.preparation).toEqual(["prep-brief-2026-11-08.md", "screen-cribcard.html"]);
    expect(e.earlier_rounds).toEqual([]);
    expect(e.user_message).toContain("Ask about the test rig.");
    expect(e.user_message).toContain("Month-end close time down 30%");
    expect(e.user_message).toContain("The month-end close rebuild");
    expect(e.user_message).toContain("cut the close time by 30%");
    expect(e.user_message).not.toContain("9,500 customer accounts");
    expect(e.system_prompt).toContain("THE ACCOUNT IS THE ONLY SOURCE");
    expect(e.system_prompt).toContain("no score");
  });

  it("writes the three files and changes nothing else", async () => {
    const kbBefore = readFileSync(kbFile, "utf8");
    const r = await saveDebrief(store, appId, debrief());
    expect(r).toMatchObject({ slot: "2026-11-10", replaced: false, files: { call_notes: "call-notes-2026-11-10.md", feedback: "debrief-2026-11-10.md", data: "debrief-2026-11-10.json" } });
    expect(r.numbers_to_tell.map((n) => n.number)).toEqual(["45%", "12,000", "$2M"]);
    expect(r.preparation_on_file).toEqual(["prep-brief-2026-11-08.md", "screen-cribcard.html"]);
    expect(readFileSync(inApp("call-notes-2026-11-10.md"), "utf8")).toContain("# Recruiter screen, 2026-11-10: Mina Dravik");
    expect(readFileSync(inApp("debrief-2026-11-10.md"), "utf8")).toContain("your metrics register holds it as PARTIAL");
    expect(JSON.parse(readFileSync(inApp("debrief-2026-11-10.json"), "utf8"))).toMatchObject({ version: 1, round: 1, preparation_on_file: ["prep-brief-2026-11-08.md", "screen-cribcard.html"] });
    // No fact entered the knowledge base, and the board was not touched: both go through their own tools.
    expect(readFileSync(kbFile, "utf8")).toBe(kbBefore);
    const meta = await readMeta(store, appId);
    expect(meta?.status).toBe("captured");
    expect(meta?.interview_round).toBeUndefined();
    // What to pass to set_application_status.
    expect(r.timeline).toEqual({ status: "interviewing", interview_round: 1, note: "Recruiter screen with Mina Dravik, 2026-11-10. Next: Mina sends times for the hiring manager interview this week." });
  });

  it("the debrief's own files are not read as preparation, and are the earlier rounds of the next one", async () => {
    const e = await debriefEvidence(store, appId);
    expect(e.preparation).toEqual(["prep-brief-2026-11-08.md", "screen-cribcard.html"]);
    expect(e.earlier_rounds).toEqual(["call-notes-2026-11-10.md", "debrief-2026-11-10.md"]);
    expect((await interviewNotes(store, appId)).map((n) => n.file)).toEqual(["call-notes-2026-11-10.md", "debrief-2026-11-10.md"]);
  });

  it("the same interview saved again replaces its files; another round on the same day gets its own", async () => {
    const again = await saveDebrief(store, appId, debrief({ next_step: "The hiring manager interview is on Thursday." }));
    expect(again).toMatchObject({ slot: "2026-11-10", replaced: true });
    expect(readFileSync(inApp("call-notes-2026-11-10.md"), "utf8")).toContain("on Thursday");
    const second = await saveDebrief(store, appId, debrief({ round: 2, round_label: "Hiring manager interview", people: [{ name: "Tobias Fenn", role: "Engineering Manager" }] }));
    expect(second).toMatchObject({ slot: "2026-11-10-round-2", replaced: false });
    expect(second.timeline.interview_round).toBe(2);
    expect(readFileSync(inApp("call-notes-2026-11-10.md"), "utf8")).toContain("Mina Dravik");
  });

  it("never replaces call notes the person wrote by hand", async () => {
    await store.writeFile(["applications", appId, "call-notes-2026-11-12.md"], "# My own notes\n\nWritten by hand.\n");
    const r = await saveDebrief(store, appId, debrief({ date: "2026-11-12", round: 3, round_label: "Panel" }));
    expect(r.slot).toBe("2026-11-12-round-3");
    expect(readFileSync(inApp("call-notes-2026-11-12.md"), "utf8")).toBe("# My own notes\n\nWritten by hand.\n");
  });

  it("keeps a later status, and never lowers the round", async () => {
    const other = (await createApplication(store, { company: "Quillfeather Labs", role: "Test Engineer", snapshotMarkdown: "# Test Engineer\nTest things.", source_url_unavailable: true })).id;
    await store.writeJson(["applications", other, "application-meta.json"], { ...(await readMeta(store, other)), status: "rejected", interview_round: 3 });
    const r = await saveDebrief(store, other, debrief());
    expect(r.timeline).toMatchObject({ status: "rejected", interview_round: 3 });
  });

  it("refuses a date that is not a date, and an application that does not exist", async () => {
    await expect(saveDebrief(store, appId, debrief({ date: "last Tuesday" }))).rejects.toThrow(/YYYY-MM-DD/);
    await expect(saveDebrief(store, "2026-01-01_nobody_nothing", debrief())).rejects.toThrow(/Application not found/);
  });

  it("an answer given aloud has its own entry in the answer bank, beside the written one", async () => {
    await upsertQA(store, { canonical_question: "Why this role?", answer: "Written for a form.", topics: ["motivation"], at: "2026-11-01T00:00:00Z" });
    const spoken = await upsertQA(store, { canonical_question: "Why this role?", answer: "Said in the interview.", topics: ["motivation"], at: "2026-11-10T00:00:00Z", kind: "interview" });
    expect(spoken).toMatchObject({ slug: "interview-why-this-role", topics: ["motivation", "interview"], kind: "interview" });
    expect((await readQA(store, "why-this-role"))?.answer).toBe("Written for a form.");
    expect(await readQA(store, "interview-why-this-role")).toMatchObject({ answer: "Said in the interview.", kind: "interview" });
  });
});
