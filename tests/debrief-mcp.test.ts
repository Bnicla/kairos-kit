import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { LocalStore } from "@/store/local-fs";
import { createApplication } from "@kairos/engine/applications";

/**
 * The real MCP server over stdio against a temporary data folder: a
 * preparation brief is kept, an interview is debriefed, the board is told,
 * an answer goes to the answer bank and a fact to the knowledge base only
 * through their own tools. Every person, company and number is invented.
 */
describe("Kairos MCP server: interview debrief", () => {
  const home = mkdtempSync(join(tmpdir(), "kairos-debrief-mcp-"));
  let client: Client;
  let appId: string;
  const asked: string[] = [];
  const json = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0]?.text ?? "null");
  const inApp = (file: string) => join(home, "applications", appId, file);
  const kbFile = join(home, "knowledge-base", "experiences", "01-ledgerly-engineer.md");

  const debrief = {
    date: "2026-11-10",
    round: 1,
    round_label: "Recruiter screen",
    source: "own_account",
    people: [{ name: "Mina Dravik", role: "Talent Partner" }],
    questions: [
      { question: "What did you build at Ledgerly?", answer_given: "I rebuilt the month-end close job. It cut the close time by 30% and saved about $2M a year." },
      { question: "Why this role?", answer_given: "I want to work on control software that people use every day." },
    ],
    they_said: { process: ["Three more interviews."] },
    next_step: "Mina sends times this week.",
    feedback: { not_shown: ["Your account gives your answers in summary, so it does not show which ran long."] },
    said_not_in_knowledge_base: [{ said: "It saved about $2M a year.", in_answer_to: "What did you build at Ledgerly?", experience: "01-ledgerly-engineer.md", section: "Deeper detail" }],
  };

  beforeAll(async () => {
    const store = new LocalStore(home);
    await store.writeFile(["profile.md"], "---\nname: Jordan Example\n---\n# Candidate profile\n");
    await store.writeFile(
      ["knowledge-base", "experiences", "01-ledgerly-engineer.md"],
      "---\nid: ledgerly-engineer\ncompany: Ledgerly\ntitle: Software Engineer\nstart: '2023'\nend: '2025'\n---\n\n## Achievements\n- Rebuilt the month-end close job, which cut the close time by 30%. [R]\n",
    );
    await store.writeFile(["knowledge-base", "metrics-register.md"], "# Metrics register\n\n## Ledgerly\n\n**Month-end close time down 30%** — DEFENDED\n- Baseline: ten working days.\n");
    appId = (await createApplication(store, { company: "Northwind Robotics", role: "Controls Engineer", snapshotMarkdown: "# Controls Engineer\nBuild and test controller software.", source_url_unavailable: true })).id;
    client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(req.params.message);
      return { action: "accept" };
    });
    await client.connect(
      new StdioClientTransport({
        command: "npx",
        args: ["tsx", "apps/local/mcp/server.ts"],
        env: { ...process.env, KAIROS_HOME: home } as Record<string, string>,
        stderr: "ignore",
      }),
    );
  }, 60_000);

  afterAll(async () => {
    await client?.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("save_prep_brief keeps the brief with the application, without asking", async () => {
    const r = json(await client.callTool({ name: "save_prep_brief", arguments: { appId, brief: "# Brief\n\nLead with the close job and its 30%.", date: "2026-11-08" } }));
    expect(r).toMatchObject({ ok: true, saved: "prep-brief-2026-11-08.md", replaced: false });
    expect(readFileSync(inApp("prep-brief-2026-11-08.md"), "utf8")).toContain("Lead with the close job");
    expect(asked).toEqual([]);
  });

  it("get_debrief_evidence says whose evidence it is, and what the interview is measured against", async () => {
    const r = json(await client.callTool({ name: "get_debrief_evidence", arguments: { appId } }));
    expect(r.evidence_for).toMatchObject({ appId, company: "Northwind Robotics" });
    expect(r.preparation_on_file).toEqual(["prep-brief-2026-11-08.md"]);
    expect(r.system_prompt).toContain("You NEVER fabricate");
    expect(r.user_message).toContain("Lead with the close job and its 30%.");
    expect(r.user_message).toContain("OUTPUT CONTRACT");
  });

  it("save_debrief writes the notes and the feedback, tells the numbers, and touches neither the knowledge base nor the board", async () => {
    const kbBefore = readFileSync(kbFile, "utf8");
    const r = json(await client.callTool({ name: "save_debrief", arguments: { appId, debrief } }));
    expect(r).toMatchObject({ ok: true, replaced: false, saved: { call_notes: "call-notes-2026-11-10.md", feedback: "debrief-2026-11-10.md", data: "debrief-2026-11-10.json" } });
    expect(r.numbers.said).toBe(2);
    expect(r.numbers.to_tell_the_user).toEqual([expect.objectContaining({ number: "$2M", standing: "not_in_knowledge_base", say: expect.stringContaining("it is not in your knowledge base") })]);
    expect(r.next.join("\n")).toMatch(/set_application_status\(.*"status":"interviewing".*"interview_round":1/);
    expect(r.next.join("\n")).toContain('kind: "interview"');
    expect(r.next.join("\n")).toContain("save_confirmed_fact");
    expect(readFileSync(inApp("call-notes-2026-11-10.md"), "utf8")).toContain("# Recruiter screen, 2026-11-10: Mina Dravik");
    expect(readFileSync(inApp("debrief-2026-11-10.md"), "utf8")).toContain("Measured against the preparation on file: prep-brief-2026-11-08.md.");
    expect(readFileSync(kbFile, "utf8")).toBe(kbBefore);
    const app = json(await client.callTool({ name: "read_application", arguments: { appId } }));
    expect(app.meta.status).toBe("captured");
    // The next preparation reads what this interview left.
    expect(app.interview_notes.map((n: { file: string }) => n.file)).toEqual(["call-notes-2026-11-10.md", "debrief-2026-11-10.md"]);
    expect(asked).toEqual([]);
  });

  it("a debrief with a date that is not a date is refused, and nothing is written", async () => {
    const r = await client.callTool({ name: "save_debrief", arguments: { appId, debrief: { ...debrief, date: "yesterday" } } });
    expect(r.isError).toBe(true);
    expect(existsSync(inApp("call-notes-yesterday.md"))).toBe(false);
  });

  it("the board is told through set_application_status", async () => {
    const r = json(await client.callTool({ name: "set_application_status", arguments: { appId, status: "interviewing", interview_round: 1, note: "Recruiter screen with Mina Dravik, 2026-11-10." } }));
    expect(r).toMatchObject({ ok: true, status: "interviewing" });
    const app = json(await client.callTool({ name: "read_application", arguments: { appId } }));
    expect(app.meta.interview_round).toBe(1);
    expect(app.meta.status_history.at(-1)).toMatchObject({ status: "interviewing", note: "Recruiter screen with Mina Dravik, 2026-11-10." });
  });

  it("save_qa with kind interview asks the user, and keeps the answer apart from the form's answers", async () => {
    const r = json(await client.callTool({ name: "save_qa", arguments: { appId, question: "Why this role?", answer: "I want to work on control software that people use every day.", topics: ["motivation"], kind: "interview" } }));
    expect(r).toMatchObject({ ok: true, savedToBank: true, kind: "interview" });
    expect(asked.at(-1)).toContain("an answer you gave in an interview at Northwind Robotics");
    expect(JSON.parse(readFileSync(inApp("interview-questions.json"), "utf8"))).toEqual([{ question: "Why this role?", answer: "I want to work on control software that people use every day." }]);
    expect(existsSync(inApp("questions.json"))).toBe(false);
    const found = json(await client.callTool({ name: "search_qa_bank", arguments: { question: "Why do you want this role?" } }));
    expect(JSON.stringify(found)).toContain("interview-why-this-role");
  });

  it("a fact said in the interview enters the knowledge base only through save_confirmed_fact, with the user's approval", async () => {
    const before = asked.length;
    const r = json(await client.callTool({ name: "save_confirmed_fact", arguments: { fileName: "01-ledgerly-engineer.md", section: "Deeper detail", content: "- The close job saved about $2M a year in overtime." } }));
    expect(r).toMatchObject({ ok: true, tagged: "[C]" });
    expect(asked.length).toBe(before + 1);
    expect(readFileSync(kbFile, "utf8")).toMatch(/saved about \$2M a year in overtime\..*\[C\]/);
  });
});
