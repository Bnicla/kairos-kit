/**
 * The user's approval in Claude's own permission card, for a client whose confirmation box never reaches them.
 *
 * Measured on 25 November 2026 in the Claude desktop app (Code tab, Claude Code 2.1.330): Claude Code runs there in
 * print mode, declares elicitation, and answers every elicitation "decline" by itself in 4 to 8 ms without showing
 * anything (its log: "Elicitation request received in print mode"). Every save was refused although the user had
 * said yes.
 *
 * So the save is done in two steps. The save tool saves nothing: it keeps the change pending and returns the exact
 * text and a token. The model then calls confirm_save with the token and that text. confirm_save is on the "ask"
 * list of the project's Claude Code settings (.claude/settings.json), so Claude Code shows the user a permission card
 * with the text before the call runs, in every permission mode, auto mode included (Claude Code's documentation,
 * permission modes: "Actions no mode auto-approves" lists tools matched by an explicit ask rule). The user's Allow is
 * the approval; the model cannot give it. confirm_save refuses to save when no ask rule covers it, because without
 * one the call could run unseen.
 *
 * The save is run again on approval and goes through only if the change is still exactly the one shown.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOSTS, type Host } from "@kairos/engine/hosts";
import type { Confirmer } from "./record-confirm";

/** How long a pending change can still be approved. */
export const PENDING_TTL_MS = 15 * 60_000;
/** Changes waiting at a time; one more drops the oldest. */
export const MAX_PENDING = 20;
/** The tool that applies a pending change, and its name as Claude Code's permission rules write it. */
export const CONFIRM_TOOL = "confirm_save";
export const CONFIRM_RULE = `mcp__kairos__${CONFIRM_TOOL}`;

interface Parked {
  tool: string;
  args: unknown;
  /** What the user is shown. */
  text: string;
  digest: string;
  at: number;
}

/** The minimum of a tool result this module reads and writes. */
export interface PendingResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const digestOf = (text: string) => createHash("sha256").update(squash(text)).digest("hex");
const keyOf = (tool: string, args: unknown, digest: string) => createHash("sha256").update(JSON.stringify([tool, args, digest])).digest("hex");
/** The message without its last line ("Accept saves this..."), which names a button the permission card does not have. */
export const shown = (message: string) => message.replace(/\n\nAccept [^\n]*$/, "").trim();

export type Approved = { tool: string; args: unknown; key: string } | { error: string };

export class PendingSaves {
  private parked = new Map<string, Parked>();
  private approved = new Set<string>();
  private asked = new WeakMap<object, { token: string; parked: Parked }>();

  /** `host` names the app whose approval prompt the user sees (wording only; the check is askRuleFor's). */
  constructor(
    private readonly now: () => number = Date.now,
    private readonly host: () => Host = () => HOSTS["claude-code"],
  ) {}

  private sweep(): void {
    const t = this.now();
    for (const [k, p] of this.parked) if (t - p.at > PENDING_TTL_MS) this.parked.delete(k);
    // The map keeps the order changes were added in: the first ones are the oldest.
    for (const k of [...this.parked.keys()].slice(0, Math.max(0, this.parked.size - (MAX_PENDING - 1)))) this.parked.delete(k);
  }

  /** The approval step for one tool call (`call` identifies it): passes a change the user approved, keeps any other pending. */
  confirmer(call: { tool: string; args: unknown }): Confirmer {
    return {
      // A permission card has Allow and Deny only: no choice can be offered with the change.
      noChoice: true,
      supportsElicitation: () => true,
      elicit: async ({ message }) => {
        const text = shown(message);
        const digest = digestOf(text);
        if (this.approved.delete(keyOf(call.tool, call.args, digest))) return { action: "accept" };
        this.sweep();
        const parked: Parked = { tool: call.tool, args: call.args, text, digest, at: this.now() };
        const token = randomBytes(4).toString("hex");
        this.parked.set(token, parked);
        this.asked.set(call, { token, parked });
        return { action: "decline" };
      },
    };
  }

  /** The refusal of a call whose change is pending, rewritten into what the model does next. Any other result is returned as it is. */
  finish<R extends PendingResult>(call: object, result: R): R | PendingResult {
    const a = this.asked.get(call);
    if (!a) return result;
    this.asked.delete(call);
    return {
      content: [
        {
          type: "text",
          text: [
            `NOT SAVED YET. Kairos saves a change only when the user approves it in ${this.host().approvalPrompt}.`,
            this.host().id === "claude-code"
              ? `Call ${CONFIRM_TOOL} now, with token "${a.token}" and approved_text set to the text between the two lines, exactly as written. Claude shows the user a permission card with that text: Allow saves it, Deny saves nothing.`
              : `Call ${CONFIRM_TOOL} now, with token "${a.token}" and approved_text set to the text between the two lines, exactly as written. ${this.host().app} asks the user before that call runs, with that text: approving saves it, refusing saves nothing.`,
            this.host().id === "claude-code"
              ? "Do not ask in the chat first, do not summarise the text, and do not call the save tool again. If the user denies the card, the change is not saved; say so in one line."
              : "Do not ask in the chat first, do not summarise the text, and do not call the save tool again. If the user refuses, the change is not saved; say so in one line.",
            "-----",
            a.parked.text,
            "-----",
          ].join("\n"),
        },
      ],
    };
  }

  /** confirm_save: the pending call to run again, or why it cannot be. */
  approve(token: string, approvedText: string): Approved {
    this.sweep();
    const p = this.parked.get(token);
    if (!p) return { error: "Nothing was saved: no change is waiting under this token (a change waits 15 minutes). Call the save tool again for a new preview." };
    if (digestOf(approvedText) !== p.digest) {
      return { error: "Nothing was saved: approved_text is not the text of the change. Pass the text between the two lines of the preview, exactly as written." };
    }
    this.parked.delete(token);
    const key = keyOf(p.tool, p.args, p.digest);
    this.approved.add(key);
    return { tool: p.tool, args: p.args, key };
  }

  /** After the approved call ran: an approval never outlives its one run. */
  release(key: string): void {
    this.approved.delete(key);
  }
}

/** The settings files Claude Code reads for a project, most local last (managed settings are the organisation's and not read here). */
export function settingsFiles(projectDir: string, home = os.homedir()): string[] {
  return [path.join(home, ".claude", "settings.json"), path.join(projectDir, ".claude", "settings.json"), path.join(projectDir, ".claude", "settings.local.json")];
}

/** Whether a rule names confirm_save: the tool itself, or every tool of the server. */
const covers = (rule: unknown) => typeof rule === "string" && [CONFIRM_RULE, "mcp__kairos", "mcp__kairos__*"].includes(rule.trim());

/**
 * Whether an "ask" rule makes Claude Code show the user a card before confirm_save runs. Ask rules win over allow
 * rules, so an "allow" for the tool (a click on "don't ask again") does not remove the card while the ask rule stays.
 */
export function askRuleFor(
  projectDir: string,
  home = os.homedir(),
  read: (file: string) => string | null = readOrNull,
  sessionStarted: number | null = sessionStart(),
  changedAt: (file: string) => number | null = mtimeOrNull,
): { ok: true; file: string } | { ok: false; why: string } {
  const files = settingsFiles(projectDir, home);
  for (const file of files) {
    const raw = read(file);
    if (raw === null) continue;
    try {
      const ask = (JSON.parse(raw) as { permissions?: { ask?: unknown } }).permissions?.ask;
      if (!(Array.isArray(ask) && ask.some(covers))) continue;
      // A Claude Code session reads its permission rules when it starts: a rule written later may not reach this session's card.
      const changed = changedAt(file);
      if (sessionStarted !== null && changed !== null && changed > sessionStarted) {
        return { ok: false, why: `Nothing was saved: the setting that makes Claude show its permission card for ${CONFIRM_TOOL} changed after this Claude Code session started (${file}), so this session may not show the card. Start a new Claude Code session and save again.` };
      }
      return { ok: true, file };
    } catch {
      // A file Claude Code cannot read either: it holds no rule.
    }
  }
  return {
    ok: false,
    why: `Nothing was saved: Kairos saves a change only after you approve it in Claude's permission card, and no Claude Code setting makes that card appear (an "ask" rule for ${CONFIRM_RULE}). Add "${CONFIRM_RULE}" to permissions.ask in ${path.join(projectDir, ".claude", "settings.json")}, start a new Claude Code session, and save again.`,
  };
}

/** A rule check's answer: the file that makes the host ask, or why nothing can be saved. */
export type RuleCheck = { ok: true; file: string } | { ok: false; why: string };

type Read = (file: string) => string | null;
type ChangedAt = (file: string) => number | null;

/**
 * Whether the host asks the user before confirm_save runs, for each host the Kit installs into. The installer
 * writes the setting each one needs (kit/files/install.mjs); without it nothing is saved.
 *
 *   claude-code  an "ask" rule in .claude/settings.json (askRuleFor);
 *   codex        approval_mode = "prompt" for the tool in config.toml ([mcp_servers.kairos.tools.confirm_save]),
 *                or default_tools_approval_mode = "prompt" or "writes" for the server with no tool-level override;
 *   gemini-cli   an ask_user rule in a user policy file (~/.gemini/policies/*.toml; a workspace policy has no
 *                effect today) and no `trust: true` on the server;
 *   antigravity  MCP tools ask unless an allow rule names them: refused when a config file allows confirm_save.
 *
 * Any other host: the Claude Code rule, since an unknown client is most likely a Claude one.
 */
export function approvalRuleFor(
  hostId: string,
  projectDir: string,
  home = os.homedir(),
  read: Read = readOrNull,
  sessionStarted: number | null = sessionStart(),
  changedAt: ChangedAt = mtimeOrNull,
  list: (dir: string) => string[] = listOrEmpty,
): RuleCheck {
  const fresh = (file: string, app: string): RuleCheck => {
    const changed = changedAt(file);
    if (sessionStarted !== null && changed !== null && changed > sessionStarted) {
      return { ok: false, why: `Nothing was saved: the setting that makes ${app} ask you before ${CONFIRM_TOOL} runs changed after this session started (${file}), so this session may not ask. Start a new ${app} session and save again.` };
    }
    return { ok: true, file };
  };
  if (hostId === "codex") {
    const files = [path.join(home, ".codex", "config.toml"), path.join(projectDir, ".codex", "config.toml")];
    let found: { file: string; asks: boolean } | null = null;
    for (const file of files) {
      const raw = read(file);
      if (raw === null) continue;
      const tables = parseToml(raw).tables;
      const tool = tables.get("mcp_servers.kairos.tools.confirm_save")?.approval_mode;
      const server = tables.get("mcp_servers.kairos")?.default_tools_approval_mode;
      if (typeof tool === "string") found = { file, asks: tool === "prompt" };
      else if (typeof server === "string") found = { file, asks: server === "prompt" || server === "writes" };
    }
    if (found?.asks) return fresh(found.file, "Codex");
    return {
      ok: false,
      why: `Nothing was saved: Kairos saves a change only after you approve it in Codex's approval prompt, and no Codex setting makes that prompt appear. Add these two lines to ${files[0]}, start a new Codex session, and save again:\n[mcp_servers.kairos.tools.${CONFIRM_TOOL}]\napproval_mode = "prompt"`,
    };
  }
  if (hostId === "gemini-cli") {
    for (const file of [path.join(home, ".gemini", "settings.json"), path.join(projectDir, ".gemini", "settings.json")]) {
      const raw = read(file);
      if (raw === null) continue;
      try {
        if ((JSON.parse(raw) as { mcpServers?: Record<string, { trust?: unknown }> }).mcpServers?.kairos?.trust === true) {
          return { ok: false, why: `Nothing was saved: the kairos server is marked "trust": true in ${file}, so Gemini CLI runs ${CONFIRM_TOOL} without asking you. Remove that line, start a new session, and save again.` };
        }
      } catch {
        /* unreadable: no setting */
      }
    }
    const dir = path.join(home, ".gemini", "policies");
    let asking: string | null = null;
    for (const name of list(dir).filter((n) => n.endsWith(".toml")).sort()) {
      const file = path.join(dir, name);
      const raw = read(file);
      if (raw === null) continue;
      for (const rule of parseToml(raw).arrays.get("rule") ?? []) {
        if (rule.mcpName !== "kairos" || (rule.toolName !== undefined && rule.toolName !== CONFIRM_TOOL && rule.toolName !== "*")) continue;
        if (rule.decision === "allow") {
          return { ok: false, why: `Nothing was saved: ${file} allows ${CONFIRM_TOOL} without asking you. Change its decision to "ask_user", start a new session, and save again.` };
        }
        if (rule.decision === "ask_user") asking = file;
      }
    }
    if (asking) return fresh(asking, "Gemini CLI");
    return {
      ok: false,
      why: `Nothing was saved: Kairos saves a change only after you approve it in Gemini CLI's confirmation prompt, and no policy makes that prompt appear. Create ${path.join(dir, "kairos.toml")} with these lines, start a new session, and save again:\n[[rule]]\nmcpName = "kairos"\ntoolName = "${CONFIRM_TOOL}"\ndecision = "ask_user"\npriority = 900`,
    };
  }
  if (hostId === "antigravity") {
    const files = [path.join(home, ".gemini", "config", "mcp_config.json"), path.join(projectDir, ".agents", "mcp_config.json")];
    const allows = new RegExp(`mcp\\(\\s*kairos\\s*(?:/\\s*(?:${CONFIRM_TOOL}|\\*)\\s*)?\\)`);
    const refused = (file: string): RuleCheck => ({ ok: false, why: `Nothing was saved: ${file} lets Antigravity run ${CONFIRM_TOOL} without asking you. Remove that allow rule, start a new session, and save again.` });
    for (const file of files) {
      const raw = read(file);
      if (raw !== null && allows.test(raw)) return refused(file);
    }
    // The CLI's own settings hold its permission rules (permissions.allow, checked with agy 1.5.32); mcp(*) allows every MCP tool.
    const settings = path.join(home, ".gemini", "antigravity-cli", "settings.json");
    const raw = read(settings);
    if (raw !== null) {
      try {
        const allow = (JSON.parse(raw) as { permissions?: { allow?: unknown } }).permissions?.allow;
        if (Array.isArray(allow) && allow.some((r) => typeof r === "string" && (allows.test(r) || /^\s*mcp\(\s*\*\s*\)\s*$/.test(r)))) return refused(settings);
      } catch {
        /* unreadable: no rule */
      }
    }
    // Antigravity asks before an MCP tool unless a rule allows it (antigravity.google/docs/mcp).
    return { ok: true, file: "Antigravity's default (MCP tools ask)" };
  }
  return askRuleFor(projectDir, home, read, sessionStarted, changedAt);
}

/**
 * The little TOML Kairos reads: [table] and [[array]] headers, and key = value lines with a quoted string, a
 * number or a boolean. Anything else is skipped. Enough for config.toml and policy files; not a general parser.
 */
export function parseToml(raw: string): { tables: Map<string, Record<string, unknown>>; arrays: Map<string, Record<string, unknown>[]> } {
  const tables = new Map<string, Record<string, unknown>>();
  const arrays = new Map<string, Record<string, unknown>[]>();
  let current: Record<string, unknown> = {};
  tables.set("", current);
  const unquote = (k: string) => k.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
  const key = (h: string) => h.split(".").map(unquote).join(".");
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    let m = line.match(/^\[\[\s*([^\]]+?)\s*\]\](?:\s*#.*)?$/);
    if (m) {
      const list = arrays.get(key(m[1])) ?? [];
      current = {};
      list.push(current);
      arrays.set(key(m[1]), list);
      continue;
    }
    m = line.match(/^\[\s*([^\]]+?)\s*\](?:\s*#.*)?$/);
    if (m) {
      current = tables.get(key(m[1])) ?? {};
      tables.set(key(m[1]), current);
      continue;
    }
    m = line.match(/^("[^"]*"|'[^']*'|[A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!m) continue;
    const v = m[2].trim();
    const str = v.match(/^"((?:[^"\\]|\\.)*)"/) ?? v.match(/^'([^']*)'/);
    let value: unknown;
    if (str) value = str[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    else {
      const bare = v.replace(/\s+#.*$/, "");
      value = bare === "true" ? true : bare === "false" ? false : /^-?\d+(?:\.\d+)?$/.test(bare) ? Number(bare) : bare;
    }
    current[unquote(m[1])] = value;
  }
  return { tables, arrays };
}

function listOrEmpty(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * When this Claude Code session started: the dev proxy's start (KAIROS_SESSION_STARTED, it restarts the server on each
 * edit but lives as long as the session), else this process's own start (Claude Code starts the server with the session).
 */
export function sessionStart(env: Record<string, string | undefined> = process.env): number {
  const given = Number(env.KAIROS_SESSION_STARTED);
  return Number.isFinite(given) && given > 0 ? given : Date.now() - process.uptime() * 1000;
}

function mtimeOrNull(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
