import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { askToSave, type Confirmer, type ElicitResult } from "../apps/local/lib/record-confirm";
import { withFallback, type ClientState } from "../apps/local/lib/answers-alone";
import { CONFIRM_RULE, PendingSaves, askRuleFor as askRuleForRaw } from "../apps/local/lib/pending-confirm";
// The fake files below are named with "/"; on Windows the code joins paths with a backslash. Both sides are compared with "/".
const slashed = (s: string) => s.replace(/\\/g, "/");
const slash = <R extends { ok: true; file: string } | { ok: false; why: string }>(r: R): R => (r.ok ? { ...r, file: slashed(r.file) } : { ...r, why: slashed(r.why) });
const askRuleFor = (...a: Parameters<typeof askRuleForRaw>) => slash(askRuleForRaw(...a));

/** A client confirmation that answers `action` after `ms` on a fake clock. */
function client(action: ElicitResult["action"], ms: number, clock: { t: number }, seen: string[] = []): Confirmer {
  return {
    supportsElicitation: () => true,
    elicit: async (p) => {
      seen.push(p.message);
      clock.t += ms;
      return { action };
    },
  };
}

describe("a client that answers its own confirmation (desktop Code tab)", () => {
  it("a decline faster than a person can is not the user's: the change is kept pending", async () => {
    const clock = { t: 0 };
    const state: ClientState = {};
    const pending = new PendingSaves();
    const call = { tool: "save_confirmed_fact", args: { a: 1 } };
    const c = withFallback(client("decline", 8, clock), pending.confirmer(call), state, () => clock.t);
    expect(await askToSave(c, "add a fact", ["- a fact"])).toMatch(/^Nothing was saved/);
    expect(state.answersAlone).toBe(true);
    const out = pending.finish(call, { content: [{ type: "text", text: "refused" }], isError: true });
    expect(out.content[0].text).toMatch(/^NOT SAVED YET/);
    expect(out.isError).toBeUndefined();
  });

  it("a person's decline in the client's own box stands, and nothing is kept pending", async () => {
    const clock = { t: 0 };
    const pending = new PendingSaves();
    const call = { tool: "t", args: {} };
    const c = withFallback(client("decline", 4_000, clock), pending.confirmer(call), {}, () => clock.t);
    expect(await askToSave(c, "add a fact", ["- a fact"])).toMatch(/^Nothing was saved: the user declined this change\./);
    const r = { content: [{ type: "text" as const, text: "x" }] };
    expect(pending.finish(call, r)).toBe(r);
  });

  it("a person's accept in the client's own box saves at once, however fast", async () => {
    const clock = { t: 0 };
    const c = withFallback(client("accept", 2, clock), new PendingSaves().confirmer({ tool: "t", args: {} }), {}, () => clock.t);
    expect(await askToSave(c, "add a fact", ["- a fact"])).toBeNull();
  });

  it("no other way: nothing saved, and the message does not say the user declined", async () => {
    const clock = { t: 0 };
    const r = await askToSave(withFallback(client("decline", 8, clock), null, {}, () => clock.t), "add a fact", ["- a fact"]);
    expect(r).toMatch(/^Nothing was saved: Claude Code answered the confirmation by itself in 8 ms/);
    expect(r).not.toMatch(/user declined/);
  });

  it("a closed box is reported as closed, not as a decline", async () => {
    const r = await askToSave({ supportsElicitation: () => true, elicit: async () => ({ action: "cancel" }) }, "add a fact", ["- a fact"]);
    expect(r).toMatch(/^Nothing was saved: the confirmation was closed without an answer/);
  });
});

describe("pending saves", () => {
  const text = "Kairos: add a fact\n\n- a fact";
  const park = async (p: PendingSaves, call: { tool: string; args: unknown }) => {
    expect((await p.confirmer(call).elicit({ message: `${text}\n\nAccept saves this.`, requestedSchema: { type: "object", properties: {} } })).action).toBe("decline");
    return /token "([0-9a-f]+)"/.exec(p.finish(call, { content: [{ type: "text", text: "" }] }).content[0].text)![1];
  };

  it("approved with the exact text: the same call, run again, goes through once", async () => {
    const p = new PendingSaves();
    const call = { tool: "save_confirmed_fact", args: { content: "- a fact" } };
    const token = await park(p, call);
    const go = p.approve(token, text);
    expect("error" in go).toBe(false);
    if ("error" in go) return;
    const again = { tool: go.tool, args: go.args };
    expect((await p.confirmer(again).elicit({ message: `${text}\n\nAccept saves this.`, requestedSchema: { type: "object", properties: {} } })).action).toBe("accept");
    p.release(go.key);
    expect((await p.confirmer(again).elicit({ message: `${text}\n\nAccept saves this.`, requestedSchema: { type: "object", properties: {} } })).action).toBe("decline");
    expect("error" in p.approve(token, text)).toBe(true);
  });

  it("refused when the text differs, when the token is unknown, and after 15 minutes", async () => {
    let t = 0;
    const p = new PendingSaves(() => t);
    const token = await park(p, { tool: "t", args: {} });
    expect(p.approve(token, "yes")).toEqual({ error: expect.stringMatching(/not the text of the change/) });
    expect(p.approve("nope", text)).toEqual({ error: expect.stringMatching(/no change is waiting/) });
    t += 16 * 60_000;
    expect(p.approve(token, text)).toEqual({ error: expect.stringMatching(/no change is waiting/) });
  });
});

describe("the ask rule that puts confirm_save in Claude's permission card", () => {
  const files = (map: Record<string, string>) => (f: string) => map[slashed(f)] ?? null;
  it("found in the project settings, or as a rule for every Kairos tool", () => {
    expect(askRuleFor("/p", "/h", files({ "/p/.claude/settings.json": JSON.stringify({ permissions: { ask: [CONFIRM_RULE] } }) }), null)).toEqual({ ok: true, file: "/p/.claude/settings.json" });
    expect(askRuleFor("/p", "/h", files({ "/h/.claude/settings.json": JSON.stringify({ permissions: { ask: ["mcp__kairos"] } }) }), null).ok).toBe(true);
  });
  it("missing, only allowed, or in a file that does not parse: refused, with how to add it", () => {
    const none = askRuleFor("/p", "/h", files({ "/p/.claude/settings.local.json": JSON.stringify({ permissions: { allow: [CONFIRM_RULE] } }), "/p/.claude/settings.json": "{ not json" }));
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.why).toMatch(/^Nothing was saved: .*permissions\.ask in \/p\/\.claude\/settings\.json/);
  });
  it("this repository's own settings carry the rule (the Kit ships the same file)", () => {
    expect(askRuleFor(process.cwd(), "/nonexistent-home", undefined, null).ok).toBe(true);
  });
  it("a rule written after the session started is not trusted: the session may not show the card", () => {
    const read = files({ "/p/.claude/settings.json": JSON.stringify({ permissions: { ask: [CONFIRM_RULE] } }) });
    const later = askRuleFor("/p", "/h", read, 1_000, () => 2_000);
    expect(later.ok).toBe(false);
    if (!later.ok) expect(later.why).toMatch(/Start a new Claude Code session/);
    expect(askRuleFor("/p", "/h", read, 3_000, () => 2_000).ok).toBe(true);
  });
});

describe("over stdio, with a client that declines every confirmation at once (as Claude Code does in the desktop app)", () => {
  const home = mkdtempSync(join(tmpdir(), "kairos-pending-home-"));
  const project = mkdtempSync(join(tmpdir(), "kairos-pending-project-"));
  const role = join(home, "knowledge-base", "experiences", "01-ledgerly.md");
  mkdirSync(join(home, "knowledge-base", "experiences"), { recursive: true });
  writeFileSync(role, "---\nid: ledgerly\ncompany: Ledgerly\ntitle: Analyst\nstart: '2024'\nend: '2025'\n---\n\n## Summary\nAnalyst on the finance team. [R]\n\n## Deeper detail\n- Built the monthly close report. [R]\n");
  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });

  async function connect(askRule: boolean) {
    rmSync(join(project, ".claude"), { recursive: true, force: true });
    if (askRule) {
      mkdirSync(join(project, ".claude"));
      writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: [CONFIRM_RULE] } }));
    }
    const c = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: {} } });
    let asked = 0;
    c.setRequestHandler(ElicitRequestSchema, async () => {
      asked++;
      return { action: "decline" };
    });
    await c.connect(
      new StdioClientTransport({
        command: "npx",
        args: ["tsx", "apps/local/mcp/server.ts"],
        env: { ...process.env, KAIROS_HOME: home, CLAUDE_PROJECT_DIR: project, KAIROS_TEST_FAST_MS: "1000" } as Record<string, string>,
        stderr: "ignore",
      }),
    );
    return { c, asked: () => asked };
  }
  const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]?.text ?? "";
  const fact = { fileName: "01-ledgerly.md", section: "Deeper detail", content: "- Presented the close report to the CFO each month." };

  it("the save keeps the change pending; confirm_save with the exact text saves it tagged [C]; a wrong text saves nothing", async () => {
    const { c, asked } = await connect(true);
    const first = await c.callTool({ name: "save_confirmed_fact", arguments: fact });
    expect(text(first)).toMatch(/^NOT SAVED YET/);
    expect(asked()).toBe(1);
    expect(readFileSync(role, "utf8")).not.toContain("CFO");
    const token = /token "([0-9a-f]+)"/.exec(text(first))![1];
    const shown = text(first).split("-----")[1].trim();
    expect(shown).toContain("Presented the close report to the CFO each month.");

    const wrong = await c.callTool({ name: "confirm_save", arguments: { token, approved_text: "yes" } });
    expect(wrong.isError).toBe(true);
    expect(readFileSync(role, "utf8")).not.toContain("CFO");

    const done = await c.callTool({ name: "confirm_save", arguments: { token, approved_text: shown } });
    expect(done.isError, text(done)).toBeFalsy();
    expect(JSON.parse(text(done))).toMatchObject({ ok: true, tagged: "[C]" });
    expect(readFileSync(role, "utf8")).toContain("- Presented the close report to the CFO each month. [C]");
    // The client's box is not asked again in this session: it answers by itself.
    expect(asked()).toBe(1);
    expect((await c.callTool({ name: "confirm_save", arguments: { token, approved_text: shown } })).isError).toBe(true);
    await c.close();
  }, 60_000);

  it("without the ask rule, confirm_save saves nothing and says how to add the rule", async () => {
    const { c } = await connect(false);
    const first = await c.callTool({ name: "save_confirmed_fact", arguments: { ...fact, content: "- Trained two new analysts." } });
    const token = /token "([0-9a-f]+)"/.exec(text(first))![1];
    const r = await c.callTool({ name: "confirm_save", arguments: { token, approved_text: text(first).split("-----")[1].trim() } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/permission card/);
    expect(readFileSync(role, "utf8")).not.toContain("Trained two new analysts");
    await c.close();
  }, 60_000);
});
