import { describe, expect, it } from "vitest";
import { HOSTS, chiefOfStaffLine, hostFromClientName, resolveHost } from "../packages/engine/hosts";
import { CONFIRM_RULE, PendingSaves, approvalRuleFor as approvalRuleForRaw, parseToml } from "../apps/local/lib/pending-confirm";
// The fake files below are named with "/"; on Windows the code joins paths with a backslash. Both sides are compared with "/".
const slashed = (s: string) => s.replace(/\\/g, "/");
const slash = <R extends { ok: true; file: string } | { ok: false; why: string }>(r: R): R => (r.ok ? { ...r, file: slashed(r.file) } : { ...r, why: slashed(r.why) });
const approvalRuleFor = (...a: Parameters<typeof approvalRuleForRaw>) => slash(approvalRuleForRaw(...a));
import { CODEX_TOOL_FEATURES, agyAnswer, agyMessage, modelArgs, modelCli } from "../apps/local/lib/model-cli";

/** The apps Kairos runs in: Claude Code, Codex, Antigravity, Gemini CLI, and the connector's Claude, ChatGPT and Gemini app. */
describe("which app Kairos runs in", () => {
  it("reads the client's own name, on the CLI side and on the connector side", () => {
    expect(hostFromClientName("claude-code", true)).toBe("claude-code");
    expect(hostFromClientName("codex-mcp-client", true)).toBe("codex");
    expect(hostFromClientName("gemini-cli-mcp-client", true)).toBe("gemini-cli");
    expect(hostFromClientName("antigravity", true)).toBe("antigravity");
    expect(hostFromClientName("claude-ai", false)).toBe("claude-ai");
    expect(hostFromClientName("openai-mcp", false)).toBe("chatgpt");
    expect(hostFromClientName("Google-Gemini", false)).toBe("gemini-app");
    expect(hostFromClientName("some-other-client", false)).toBe("unknown");
    expect(hostFromClientName(undefined, true)).toBe("unknown");
  });

  it("takes KAIROS_HOST over the client's name", () => {
    expect(resolveHost({ env: { KAIROS_HOST: "codex" }, clientName: "claude-code", cli: true }).id).toBe("codex");
    expect(resolveHost({ env: { KAIROS_HOST: "nonsense" }, clientName: "claude-code", cli: true }).id).toBe("claude-code");
  });

  it("names the chief of staff after the assistant", () => {
    expect(chiefOfStaffLine(HOSTS["claude-code"])).toBe("Claude is your chief of staff for your job search.");
    expect(chiefOfStaffLine(HOSTS.chatgpt)).toBe("ChatGPT is your chief of staff for your job search.");
    expect(chiefOfStaffLine(HOSTS.unknown)).toBe("Your assistant is your chief of staff for your job search.");
  });
});

describe("the setting that makes each CLI ask before confirm_save", () => {
  const files = (map: Record<string, string>) => (f: string) => map[slashed(f)] ?? null;
  const none = () => null;
  const list = (map: Record<string, string[]>) => (d: string) => map[slashed(d)] ?? [];

  it("Claude Code: the ask rule, as before", () => {
    const read = files({ "/p/.claude/settings.json": JSON.stringify({ permissions: { ask: [CONFIRM_RULE] } }) });
    expect(approvalRuleFor("claude-code", "/p", "/h", read, null, none)).toEqual({ ok: true, file: "/p/.claude/settings.json" });
    expect(approvalRuleFor("claude-code", "/p", "/h", files({}), null, none).ok).toBe(false);
  });

  it("Codex: approval_mode prompt for the tool, or a server default that asks", () => {
    const tool = '[mcp_servers.kairos]\ncommand = "node"\n\n[mcp_servers.kairos.tools.confirm_save]\napproval_mode = "prompt" # asks\n';
    expect(approvalRuleFor("codex", "/p", "/h", files({ "/h/.codex/config.toml": tool }), null, none)).toEqual({ ok: true, file: "/h/.codex/config.toml" });
    const server = '[mcp_servers.kairos]\ndefault_tools_approval_mode = "writes"\n';
    expect(approvalRuleFor("codex", "/p", "/h", files({ "/h/.codex/config.toml": server }), null, none).ok).toBe(true);
    // A tool-level setting that does not ask wins over a server default that does.
    const auto = server + '\n[mcp_servers.kairos.tools.confirm_save]\napproval_mode = "approve"\n';
    expect(approvalRuleFor("codex", "/p", "/h", files({ "/h/.codex/config.toml": auto }), null, none).ok).toBe(false);
    const missing = approvalRuleFor("codex", "/p", "/h", files({ "/h/.codex/config.toml": '[mcp_servers.kairos]\ncommand = "node"\n' }), null, none);
    expect(missing).toEqual({ ok: false, why: expect.stringContaining('approval_mode = "prompt"') });
  });

  it("Codex: a setting changed after the session started may not reach it", () => {
    const tool = '[mcp_servers.kairos.tools.confirm_save]\napproval_mode = "prompt"\n';
    const r = approvalRuleFor("codex", "/p", "/h", files({ "/h/.codex/config.toml": tool }), 1000, () => 2000);
    expect(r).toEqual({ ok: false, why: expect.stringContaining("Start a new Codex session") });
  });

  it("Gemini CLI: an ask_user policy in the user's policy folder, and no trust on the server", () => {
    const policy = '[[rule]]\nmcpName = "kairos"\ntoolName = "confirm_save"\ndecision = "ask_user"\npriority = 900\n';
    const dir = list({ "/h/.gemini/policies": ["kairos.toml"] });
    expect(approvalRuleFor("gemini-cli", "/p", "/h", files({ "/h/.gemini/policies/kairos.toml": policy }), null, none, dir)).toEqual({ ok: true, file: "/h/.gemini/policies/kairos.toml" });
    expect(approvalRuleFor("gemini-cli", "/p", "/h", files({}), null, none, dir)).toEqual({ ok: false, why: expect.stringContaining('decision = "ask_user"') });
    const allow = policy.replace("ask_user", "allow");
    expect(approvalRuleFor("gemini-cli", "/p", "/h", files({ "/h/.gemini/policies/kairos.toml": allow }), null, none, dir).ok).toBe(false);
    const trusted = files({ "/h/.gemini/policies/kairos.toml": policy, "/p/.gemini/settings.json": JSON.stringify({ mcpServers: { kairos: { trust: true } } }) });
    expect(approvalRuleFor("gemini-cli", "/p", "/h", trusted, null, none, dir)).toEqual({ ok: false, why: expect.stringContaining('"trust": true') });
  });

  it("Antigravity: asks by default, refused when a rule allows confirm_save", () => {
    expect(approvalRuleFor("antigravity", "/p", "/h", files({}), null, none).ok).toBe(true);
    const allowed = files({ "/p/.agents/mcp_config.json": '{"allow": ["mcp(kairos/confirm_save)"]}' });
    expect(approvalRuleFor("antigravity", "/p", "/h", allowed, null, none).ok).toBe(false);
    // The CLI's own permission rules: an allow for every MCP tool, or for kairos, lets confirm_save run unasked; a deny does not.
    const settings = (allow: string[], deny: string[] = []) => files({ "/h/.gemini/antigravity-cli/settings.json": JSON.stringify({ permissions: { allow, deny } }) });
    expect(approvalRuleFor("antigravity", "/p", "/h", settings(["mcp(*)"]), null, none)).toEqual({ ok: false, why: expect.stringContaining("antigravity-cli/settings.json") });
    expect(approvalRuleFor("antigravity", "/p", "/h", settings(["mcp(kairos/*)"]), null, none).ok).toBe(false);
    expect(approvalRuleFor("antigravity", "/p", "/h", settings(["mcp(kairos/list_experiences)"], ["mcp(kairos/confirm_save)"]), null, none).ok).toBe(true);
  });

  it("reads the little TOML it needs", () => {
    const t = parseToml('top = 1\n[a."b".c]\nk = "v \\"q\\""\nflag = true\n[[rule]]\nx = \'lit\'\n[[rule]]\nx = "two"\n');
    expect(t.tables.get("")).toEqual({ top: 1 });
    expect(t.tables.get("a.b.c")).toEqual({ k: 'v "q"', flag: true });
    expect(t.arrays.get("rule")).toEqual([{ x: "lit" }, { x: "two" }]);
  });
});

describe("the preview of a pending save names the app's own prompt", () => {
  it("Codex", async () => {
    const p = new PendingSaves(Date.now, () => HOSTS.codex);
    const call = { tool: "save_profile", args: {} };
    await p.confirmer(call).elicit({ message: "The change\n\nAccept saves this." } as never);
    const text = (p.finish(call, { content: [{ type: "text", text: "refused" }] }) as { content: { text: string }[] }).content[0].text;
    expect(text).toContain("Codex's approval prompt");
    expect(text).not.toContain("Claude");
  });
});

describe("headless model calls", () => {
  it("picks the CLI from KAIROS_MODEL_CLI, else Claude Code", () => {
    expect(modelCli({ KAIROS_MODEL_CLI: "codex" }, "/nowhere")).toBe("codex");
    expect(modelCli({ KAIROS_MODEL_CLI: "agy" }, "/nowhere")).toBe("antigravity");
    expect(modelCli({}, "/nowhere")).toBe("claude-code");
  });

  it("turns every tool off and reads the prompt from standard input", () => {
    expect(modelArgs("claude-code")).toEqual(["-p", "--tools", "", "--strict-mcp-config", "--no-session-persistence"]);
    const codex = modelArgs("codex", "/tmp/out.txt");
    expect(codex.slice(0, 3)).toEqual(["exec", "--sandbox", "read-only"]);
    for (const f of CODEX_TOOL_FEATURES) expect(codex.join(" ")).toContain(`--disable ${f}`);
    expect(codex).toContain("--ignore-user-config");
    expect(codex.at(-1)).toBe("-");
    const gemini = modelArgs("gemini-cli");
    expect(gemini.join(" ")).toContain("--allowed-mcp-server-names none");
    expect(gemini).not.toContain("yolo");
    // Antigravity has none of Gemini CLI's flags (agy 1.5.32 refused them): deny rules for this run, the prompt as stream-json.
    const agy = modelArgs("antigravity");
    expect(agy).not.toContain("--allowed-mcp-server-names");
    expect(agy).not.toContain("--dangerously-skip-permissions");
    expect(agy.at(-1)).toBe("-p=");
    expect(JSON.parse(agy[agy.indexOf("--settings") + 1]).permissions.deny).toEqual(expect.arrayContaining(["read_file(*)", "command(*)", "mcp(*)"]));
    expect(JSON.parse(agyMessage("hi"))).toEqual({ event: "user", message: { content: "hi" } });
  });

  it("Antigravity's answer is the result event's response; a run that ended without one is an error", () => {
    const ok = ['{"event":"init"}', '{"event":"result","result":{"status":"SUCCESS","response":"PONG\\n"}}'].join("\n");
    expect(agyAnswer(ok)).toBe("PONG\n");
    expect(() => agyAnswer('{"event":"result","result":{"status":"SUCCESS","response":""}}')).toThrow(/no answer/);
    expect(() => agyAnswer('{"event":"result","result":{"status":"ERROR","error":"boom"}}')).toThrow(/ERROR: boom/);
    expect(() => agyAnswer("not json")).toThrow(/no result/);
  });
});
