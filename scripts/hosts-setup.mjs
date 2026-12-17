#!/usr/bin/env node
// Connects the Kit to the coding CLI you use: Claude Code, Codex, Antigravity or Gemini CLI.
//
//   node scripts/hosts-setup.mjs --host codex        (claude-code, codex, antigravity, gemini-cli)
//   node scripts/hosts-setup.mjs --detect            print the CLIs found on this computer
//
// The installers run it (install.sh on a Mac, install.mjs on Windows). What it writes:
//   every host     .kairos-host in the kit folder: the CLI the daily search and the dashboard use
//                  for their model calls (not tracked by git).
//   claude-code    nothing more: the kit ships .mcp.json and .claude/settings.json (the "ask" rule
//                  that makes Claude Code ask you before a change to your knowledge base is saved).
//   codex          the kairos server in ~/.codex/config.toml (Codex reads a project's own config only
//                  in a trusted project), started from the kit folder, with approval_mode = "prompt"
//                  for confirm_save: Codex asks you before a change to your knowledge base is saved.
//                  Other sections of that file are kept as they are.
//   gemini-cli     the kit ships .gemini/settings.json (the server); this writes
//                  ~/.gemini/policies/kairos.toml, the rule that makes Gemini CLI ask before
//                  confirm_save (a policy inside the project has no effect in Gemini CLI today).
//   antigravity    the kit ships .agents/mcp_config.json (the server). Antigravity asks before an MCP
//                  tool unless a rule allows it, so nothing more is written.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HOST_IDS = ["claude-code", "codex", "antigravity", "gemini-cli"];
export const HOST_NAMES = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity", "gemini-cli": "Gemini CLI" };
/** The command each CLI is started with. */
export const HOST_COMMANDS = { "claude-code": "claude", codex: "codex", antigravity: "agy", "gemini-cli": "gemini" };

const ALIASES = { claude: "claude-code", agy: "antigravity", gemini: "gemini-cli" };
export const parseHost = (v) => {
  const s = String(v ?? "").trim().toLowerCase();
  const id = ALIASES[s] ?? s;
  return HOST_IDS.includes(id) ? id : null;
};

const SERVER_ARGS = ["--import", "tsx", "apps/local/mcp/server.ts"];

function onPath(name, env = process.env, platform = process.platform) {
  const win = platform === "win32";
  const endings = win ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of (env.PATH || env.Path || "").split(win ? ";" : delimiter).filter(Boolean)) {
    for (const end of endings) {
      try {
        if (statSync(join(dir, name + end.toLowerCase())).isFile() || statSync(join(dir, name + end)).isFile()) return join(dir, name + end);
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** The CLIs found on this computer, in the order the installer offers them. */
export function detectHosts(env = process.env, platform = process.platform) {
  const found = [];
  for (const id of HOST_IDS) {
    const extra = id === "claude-code" ? [join(homedir(), ".local", "bin", platform === "win32" ? "claude.exe" : "claude")] : [];
    if (extra.some((f) => existsSync(f)) || onPath(HOST_COMMANDS[id], env, platform)) found.push(id);
  }
  return found;
}

const tomlString = (s) => JSON.stringify(String(s));

/** The kairos server's lines for ~/.codex/config.toml. */
export function codexBlock(kit) {
  return [
    "# Kairos Kit (written by scripts/hosts-setup.mjs; run it again rather than editing these lines)",
    "[mcp_servers.kairos]",
    'command = "node"',
    `args = [${SERVER_ARGS.map(tomlString).join(", ")}]`,
    `cwd = ${tomlString(kit)}`,
    "startup_timeout_sec = 60",
    "",
    "[mcp_servers.kairos.env]",
    'KAIROS_HOST = "codex"',
    `KAIROS_PROJECT_DIR = ${tomlString(kit)}`,
    "",
    "# Codex asks you before a change to your knowledge base is saved.",
    "[mcp_servers.kairos.tools.confirm_save]",
    'approval_mode = "prompt"',
    "",
  ].join("\n");
}

/** config.toml with any earlier kairos server replaced by `block`; every other line kept. */
export function mergeCodexConfig(existing, block) {
  const lines = existing.split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    const header = line.trim().match(/^\[\[?\s*([^\]]+?)\s*\]\]?/);
    if (header) skipping = /^mcp_servers\.(?:"kairos"|kairos)(?:\.|$)/.test(header[1].trim());
    if (/^# Kairos Kit \(written by scripts\/hosts-setup\.mjs/.test(line.trim())) continue;
    if (!skipping) out.push(line);
  }
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  return (out.length ? out.join("\n") + "\n\n" : "") + block;
}

/** Gemini CLI's policy: ask before confirm_save. */
export const GEMINI_POLICY = [
  "# Kairos Kit (written by scripts/hosts-setup.mjs): Gemini CLI asks you before a change to your",
  "# knowledge base is saved. Removing this file stops Kairos from saving any change.",
  "[[rule]]",
  'mcpName = "kairos"',
  'toolName = "confirm_save"',
  'decision = "ask_user"',
  "priority = 900",
  "",
].join("\n");

/** Connect the kit to one CLI. Returns what was done, one line each. */
export function setupHost(host, { kit, home = homedir() }) {
  const done = [];
  writeFileSync(join(kit, ".kairos-host"), host + "\n");
  done.push(`Model calls (daily search, dashboard) go through ${HOST_NAMES[host]} (recorded in .kairos-host)`);
  if (host === "codex") {
    const file = join(home, ".codex", "config.toml");
    mkdirSync(dirname(file), { recursive: true });
    const before = existsSync(file) ? readFileSync(file, "utf8") : "";
    writeFileSync(file, mergeCodexConfig(before, codexBlock(kit)));
    done.push(`Codex: the kairos server added to ${file}, with an approval prompt before each save to your knowledge base`);
  } else if (host === "gemini-cli") {
    const file = join(home, ".gemini", "policies", "kairos.toml");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, GEMINI_POLICY);
    done.push(`Gemini CLI: ${file} makes it ask you before each save to your knowledge base (the server is in the kit's .gemini/settings.json)`);
  } else if (host === "antigravity") {
    done.push("Antigravity: the kairos server is in the kit's .agents/mcp_config.json; Antigravity asks before each save to your knowledge base");
  } else {
    done.push("Claude Code: the kairos server is in the kit's .mcp.json");
  }
  return done;
}

/** What to type after the install, for each CLI. */
export function nextSteps(host, kit) {
  const start = { "claude-code": "claude", codex: "codex", antigravity: "agy", "gemini-cli": "gemini" }[host];
  const setup = { "claude-code": "/setup", codex: "$kairos-setup", antigravity: "\"set up Kairos\" (or the kairos-setup skill)", "gemini-cli": "/setup" }[host];
  return [`cd "${kit}"   then   ${start}`, `Approve the 'kairos' MCP server when ${HOST_NAMES[host]} asks.`, `Type ${setup}. It asks for your documents or interviews you.`];
}

// Run as a program (not imported; under `node -e`, argv[1] is the first argument, which may be this file's path).
const evaluated = process.execArgv.some((a) => /^(-e|--eval|-p|--print)$/.test(a));
if (!evaluated && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kit = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const argv = process.argv.slice(2);
  const after = (flag) => argv[argv.indexOf(flag) + 1] ?? "";
  if (argv.includes("--detect")) {
    console.log(detectHosts().join("\n"));
  } else if (argv.includes("--parse")) {
    // The host id a name stands for, or nothing (install.sh checks --host with it).
    process.stdout.write(parseHost(after("--parse")) ?? "");
  } else if (argv.includes("--next-steps")) {
    nextSteps(parseHost(after("--next-steps")) ?? "claude-code", kit).forEach((l, i) => console.log(`  ${i + 1}. ${l}`));
  } else {
    const i = argv.indexOf("--host");
    const host = parseHost(i >= 0 ? argv[i + 1] : "");
    if (!host) {
      console.error(`--host takes one of: ${HOST_IDS.join(", ")}`);
      process.exit(2);
    }
    for (const line of setupHost(host, { kit })) console.log(`✓ ${line}`);
  }
}
