#!/usr/bin/env node
// The Kit's instructions for the coding CLIs other than Claude Code, built from Claude Code's own files.
//
//   node scripts/agent-files.mjs [--check]
//
// Source (edited by hand):  .claude/skills/kairos/SKILL.md, .claude/commands/*.md, CLAUDE.md
// Built (never edit):       .agents/skills/kairos/SKILL.md          read by Codex, Antigravity and Gemini CLI
//                           .agents/skills/kairos-<command>/SKILL.md one per command: Codex has no
//                                                                  slash commands of its own ($kairos-score)
//                           .gemini/commands/<command>.toml         Gemini CLI's /score, /tailor, ...
//                           AGENTS.md                               Codex and Antigravity's project notes
//                           GEMINI.md                               Gemini CLI's project notes
//
// --check writes nothing and exits 1 when a built file differs from what the sources give.
// The export (scripts/export-kit.mts in the private repository) runs this on every export.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Commands that work in Claude Code only: /apply fills forms through Claude in Chrome. */
export const CLAUDE_ONLY_COMMANDS = ["apply"];

const BUILT_NOTE = "Built by scripts/agent-files.mjs from .claude/skills, .claude/commands and CLAUDE.md; edit those, not this one.";

/**
 * Wording for the other CLIs. Each phrase is matched with any run of spaces or line breaks between
 * its words, so a phrase wrapped across lines in the source still matches. The test checks that no
 * "Claude" is left in a built file outside the one sentence that says /apply needs Claude Code.
 */
export const REWRITES = [
  ["isn't connected (it's registered in `.mcp.json`; a restart of Claude Code picks it up) and stop.", "isn't connected (the Kit's installer registers it for this app; a restart of the app picks it up) and stop."],
  ["Claude is the user's chief of staff for their job search: that is you.", "You are the user's chief of staff for their job search."],
  ['"Claude is your chief of staff for your job search."', '"I am your chief of staff for your job search."'],
  ["Start Claude Code from the kit folder and approve the kairos server when asked.", "Start this app from the kit folder and approve the kairos server when asked; if it is still missing, run the Kit's installer again."],
  ["Claude Code confirmation.", "confirmation from this app."],
  ["each time I change your knowledge base, Claude Code shows you the file or the full change.", "each time I change your knowledge base, this app shows you the file or the full change."],
  ['choose "Always allow" in Claude\'s box for the Kairos tools that only read', "choose to always allow, in this app's approval prompt, the Kairos tools that only read"],
  ["with the Bash tool.", "with your shell tool."],
  ["(in Claude Code they may name the file instead)", "(they may name the file instead)"],
  ["whether a restart of Claude Code is needed (it is when files under `apps/local/mcp/` or `.claude/` changed).", "whether a restart of the app is needed (it is when files under `apps/local/mcp/`, `.agents/` or `.gemini/` changed)."],
  ["Each starter command in `.claude/commands/` drives one workflow below.", "Each starter command (see \"In this app\" above) drives one workflow below."],
  ["user asks for one of these in words, follow the same command file.", "user asks for one of these in words, follow the same command (its kairos-<name> skill)."],
  ["run `/setup` (`.claude/commands/setup.md`).", "run `/setup` (the kairos-setup skill)."],
  // CLAUDE.md
  ["# Kairos Kit: notes for Claude", "# Kairos Kit: notes for the assistant"],
  ["The skill `.claude/skills/kairos/SKILL.md` holds the workflows:", "The skill `.agents/skills/kairos/SKILL.md` holds the workflows:"],
  ["On Windows the Bash tool is Git Bash, which has no zsh and no `launchctl`: never run `./install.sh` there.", "On Windows the shell has no zsh and no `launchctl`: never run `./install.sh` there."],
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrase = (s) => new RegExp(s.trim().split(/\s+/).map(escapeRe).join("\\s+"), "g");

/** The source text with the wording for the other CLIs. */
export function rewrite(text) {
  let out = text;
  for (const [from, to] of REWRITES) out = out.replace(phrase(from), to);
  return out;
}

/** A Markdown file's front matter (simple `key: value` lines) and body. */
export function splitFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        v = v.replace(/^"|"$/g, "");
      }
    }
    meta[kv[1]] = v;
  }
  return { meta, body: text.slice(m[0].length) };
}

const yamlString = (s) => JSON.stringify(String(s));
const tomlBasic = (s) => JSON.stringify(String(s));

/**
 * Antigravity: in an interactive session (agy 1.5.32, 2026-12-17) the main agent's own tool list does not always hold
 * the kairos MCP tools, and the model then said they were missing and stopped (2 runs of 4). When it reached them, it
 * was through call_mcp_tool or a subagent with MCP tools enabled. The note says so where every session reads it.
 */
const ANTIGRAVITY_MCP_NOTE =
  "In Antigravity: the kairos tools are MCP tools of the server `kairos`. If they are not in your own tool list, call them with `call_mcp_tool` (ServerName `kairos`), or through a subagent with MCP tools enabled. Never conclude that Kairos is not connected before trying that, and never read or write the user's data files instead.";

/** The note at the top of the main skill: how commands are called in each CLI. */
function commandsNote(names) {
  return [
    "## In this app",
    "",
    `This file is the Kairos skill for Codex, Antigravity and Gemini CLI. ${BUILT_NOTE}`,
    "",
    "The commands below are written `/name`. In Codex each one is a skill: `$kairos-score`, `$kairos-tailor`, and so on (or pick it in `/skills`). In Gemini CLI they are commands: `/score`, `/tailor`. Antigravity reads the same skills as Codex (kairos-score, kairos-tailor, ...); the user can also ask in words (\"score this posting\").",
    `${CLAUDE_ONLY_COMMANDS.map((c) => "`/" + c + "`").join(", ")} works in Claude Code only (it fills forms through Claude in Chrome); here, say so and stop.`,
    "",
    "When a save to the knowledge base answers NOT SAVED YET, call confirm_save as it says: this app asks the user before that call runs. Never call it for a change the user has not seen.",
    "",
    ANTIGRAVITY_MCP_NOTE,
    "",
    `Commands available here: ${names.map((n) => "`/" + n + "`").join(", ")}.`,
    "",
  ].join("\n");
}

/** Where `$ARGUMENTS` stood in a command: the user's words after the command's name. */
const ARGS_CODEX = "the text the user gave with this request (ask for it in one line when there is none)";

/** Every built file, as path (relative to the kit root) → content. */
export function buildAgentFiles(root) {
  const files = new Map();
  const skillSrc = readFileSync(join(root, ".claude/skills/kairos/SKILL.md"), "utf8");
  const commandsDir = join(root, ".claude/commands");
  const commandFiles = readdirSync(commandsDir).filter((f) => f.endsWith(".md")).sort();
  const commands = commandFiles.map((f) => ({ name: f.replace(/\.md$/, ""), ...splitFrontMatter(readFileSync(join(commandsDir, f), "utf8")) }));
  const shipped = commands.filter((c) => !CLAUDE_ONLY_COMMANDS.includes(c.name));

  // The main skill.
  const { meta, body } = splitFrontMatter(skillSrc);
  const skillBody = rewrite(body).replace(/^\s*\n/, "");
  const firstHeading = skillBody.search(/^## /m);
  const withNote = firstHeading >= 0 ? skillBody.slice(0, firstHeading) + commandsNote(shipped.map((c) => c.name)) + "\n" + skillBody.slice(firstHeading) : skillBody + "\n" + commandsNote(shipped.map((c) => c.name));
  files.set(".agents/skills/kairos/SKILL.md", `---\nname: kairos\ndescription: ${yamlString(meta.description ?? "Kairos")}\n---\n\n<!-- ${BUILT_NOTE} -->\n\n${withNote}`);

  for (const c of shipped) {
    const text = rewrite(c.body).trim();
    const description = c.meta.description ?? `Kairos /${c.name}`;
    // Codex (and Antigravity and Gemini CLI, which read the same folder): one skill per command.
    files.set(
      `.agents/skills/kairos-${c.name}/SKILL.md`,
      `---\nname: kairos-${c.name}\ndescription: ${yamlString(`Kairos /${c.name}. ${description}`)}\n---\n\n<!-- ${BUILT_NOTE} -->\n\n${text.replace(/\$ARGUMENTS/g, ARGS_CODEX)}\n`,
    );
    // Gemini CLI: a command file; {{args}} is what the user typed after the command.
    const prompt = text.replace(/\$ARGUMENTS/g, "{{args}}");
    if (prompt.includes("'''")) throw new Error(`.claude/commands/${c.name}.md holds ''' , which a Gemini command file cannot carry`);
    files.set(`.gemini/commands/${c.name}.toml`, `# ${BUILT_NOTE}\ndescription = ${tomlBasic(description)}\nprompt = '''\n${prompt}\n'''\n`);
  }

  // Project notes.
  const notesPath = join(root, "CLAUDE.md");
  if (existsSync(notesPath)) {
    const notes = rewrite(readFileSync(notesPath, "utf8"));
    files.set("AGENTS.md", `<!-- ${BUILT_NOTE} -->\n\n${notes}\n${ANTIGRAVITY_MCP_NOTE}\n`);
    files.set("GEMINI.md", `<!-- ${BUILT_NOTE} -->\n\n${notes.replace("`.agents/skills/kairos/SKILL.md`", "`.agents/skills/kairos/SKILL.md` (Gemini CLI also lists it under `/skills`)")}`);
  }
  return files;
}

/** Write the built files under `root`; with `check`, write nothing and return the paths that differ. */
export function writeAgentFiles(root, { check = false } = {}) {
  const differ = [];
  for (const [rel, content] of buildAgentFiles(root)) {
    const file = join(root, rel);
    const now = existsSync(file) ? readFileSync(file, "utf8") : null;
    if (now === content) continue;
    differ.push(rel);
    if (!check) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
  return differ;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const check = process.argv.includes("--check");
  const differ = writeAgentFiles(root, { check });
  if (check && differ.length) {
    console.error(`Out of date (run node scripts/agent-files.mjs): ${differ.join(", ")}`);
    process.exit(1);
  }
  console.log(check ? "Agent files are up to date." : differ.length ? `Written: ${differ.join(", ")}` : "Agent files were already up to date.");
}
