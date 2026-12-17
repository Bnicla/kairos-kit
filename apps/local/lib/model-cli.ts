// NOT "server-only": imported by the Next app, the MCP server and the sourcing scripts (tsx).
/**
 * One headless model call through the coding CLI the user installed the Kit for: Claude Code
 * (`claude -p`, the default), the Codex CLI (`codex exec`), the Antigravity CLI (`agy -p`) or the
 * Gemini CLI (`gemini -p`). Each is billed to the user's own plan with that CLI's sign-in.
 *
 * The CLI is KAIROS_MODEL_CLI when set (claude-code, codex, antigravity, gemini-cli), else the
 * `.kairos-host` file the installer writes at the kit root, else Claude Code.
 *
 * These calls only write text, and their prompts carry job postings (untrusted text), so the model
 * gets no tools:
 *   claude       --tools "" and no MCP servers, no saved session;
 *   codex        every tool feature off (shell, apps, plugins, browser, computer use, web search),
 *                read-only sandbox, user config ignored (so no Kairos MCP server), no saved session,
 *                run from an empty folder. Checked 2026-12-16 with codex-cli 0.163.0: asked to list a
 *                folder and read a file in it, the model's tool call was refused and it answered
 *                without the file;
 *   antigravity  deny rules for its file, shell, file-writing, MCP, browser and web tools (--settings, kept
 *                for this run only), terminal sandbox, no slash commands or skills, run from an empty
 *                folder. Checked 2026-12-17 with agy 1.5.32: by default a run read a file outside its
 *                folder and ran a shell command; with these rules it answered without either. The
 *                prompt goes in as one stream-json message (agy -p ignores plain standard input) and
 *                the answer is the "result" event's response. Plan mode is not used: there a tool the
 *                run cannot prompt for ends the run with no answer at all;
 *   gemini-cli   no MCP server and no extension allowed, default approval mode (in a run with no
 *                terminal, a tool that needs approval is refused), run from an empty folder, so the
 *                file tools see nothing. No flag turns every tool off.
 * The prompt goes in on standard input, never on the command line.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHostId, type HostId } from "@kairos/engine/hosts";
import { claudeProgram, findProgram, startCommand, type ProgramOptions } from "./programs";

export type ModelCliId = Extract<HostId, "claude-code" | "codex" | "antigravity" | "gemini-cli">;

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Which CLI runs headless model calls. */
export function modelCli(env: Record<string, string | undefined> = process.env, root = KIT_ROOT): ModelCliId {
  const pick = (v: string | undefined | null): ModelCliId | null => {
    const id = parseHostId(v);
    return id === "claude-code" || id === "codex" || id === "antigravity" || id === "gemini-cli" ? id : null;
  };
  const set = pick(env.KAIROS_MODEL_CLI);
  if (set) return set;
  try {
    const fromFile = pick(readFileSync(path.join(root, ".kairos-host"), "utf8").split("\n")[0]);
    if (fromFile) return fromFile;
  } catch {
    /* no file: Claude Code */
  }
  return "claude-code";
}

/** The CLI's program: KAIROS_MODEL_CLI_PATH when set (CLAUDE_CLI_PATH for Claude Code), else found on PATH. */
export function modelProgram(cli: ModelCliId, opts: ProgramOptions = {}): string {
  const env = opts.env ?? process.env;
  const set = env.KAIROS_MODEL_CLI_PATH?.trim();
  if (set) return set;
  if (cli === "claude-code") return claudeProgram(opts);
  const name = cli === "codex" ? "codex" : cli === "antigravity" ? "agy" : "gemini";
  return findProgram(name, opts) ?? name;
}

/** Codex features that give the model a tool. All are turned off for a headless call. */
export const CODEX_TOOL_FEATURES = [
  "shell_tool",
  "code_mode_host",
  "apps",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "in_app_browser",
  "computer_use",
  "tool_suggest",
  "skill_search",
];

/** The arguments for one headless call; `outFile` is where Codex writes its last message. */
export function modelArgs(cli: ModelCliId, outFile?: string): string[] {
  switch (cli) {
    case "claude-code":
      return ["-p", "--tools", "", "--strict-mcp-config", "--no-session-persistence"];
    case "codex":
      return [
        "exec",
        "--sandbox", "read-only",
        "--ephemeral",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--ignore-rules",
        ...CODEX_TOOL_FEATURES.flatMap((f) => ["--disable", f]),
        "-c", 'web_search="disabled"',
        ...(outFile ? ["-o", outFile] : []),
        "-",
      ];
    case "antigravity":
      return [
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--sandbox",
        "--disable-slash-commands",
        "--settings", JSON.stringify({ permissions: { deny: AGY_DENY } }),
        // -p with an empty prompt of its own: the prompt is the stream-json message on standard input.
        "-p=",
      ];
    case "gemini-cli":
      return [
        "--output-format", "text",
        "--approval-mode", "default",
        "--allowed-mcp-server-names", "none",
        "-e", "none",
        "-p", "Do what the text on standard input asks. Use no tools: answer with text only.",
      ];
  }
}

/** The environment for a call: Claude Code gets the long-lived token from its file when no sign-in is in the environment. */
export function modelEnv(cli: ModelCliId, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  if (cli === "claude-code" && !out.CLAUDE_CODE_OAUTH_TOKEN) {
    // Long-lived headless token minted via `claude setup-token`: a dev server or a scheduled task does not see the
    // interactive sign-in, so it is read from this 0600 file (the same one the daily run uses).
    const file = out.KAIROS_TOKEN_FILE ?? path.join(homedir(), ".config/kairos/claude-oauth-token");
    try {
      const tok = readFileSync(file, "utf8").replace(/\s+/g, "");
      if (tok) out.CLAUDE_CODE_OAUTH_TOKEN = tok;
    } catch {
      /* no token file: whatever sign-in exists */
    }
  }
  return out;
}

/**
 * Antigravity's deny rules for a model call: its file reads, shell commands, file writes, MCP tools, browser and web
 * tools. A deny rule refuses the tool and the model answers on; the run's own prompt-less refusal would end it empty.
 */
export const AGY_DENY = ["read_file(*)", "command(*)", "write_file(*)", "mcp(*)", "browser(*)", "read_url(*)", "search_web(*)"];

/** The one stream-json message agy -p reads on standard input. */
export const agyMessage = (prompt: string) => JSON.stringify({ event: "user", message: { content: prompt } }) + "\n";

/** The answer in agy's stream-json output: the "result" event's response. Throws when the run did not succeed. */
export function agyAnswer(stdout: string): string {
  for (const line of stdout.split("\n").reverse()) {
    let e: { event?: string; result?: { status?: string; response?: string; error?: string } };
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.event !== "result") continue;
    if (e.result?.status === "SUCCESS" && e.result.response) return e.result.response;
    throw new Error(`agy -p returned no answer (${e.result?.status ?? "no status"}${e.result?.error ? `: ${e.result.error}` : ""})`);
  }
  throw new Error("agy -p printed no result");
}

/** The app's name in messages. */
export const MODEL_CLI_NAME: Record<ModelCliId, string> = { "claude-code": "claude -p", codex: "codex exec", antigravity: "agy -p", "gemini-cli": "gemini -p" };

/** Run one headless model call and return its text. Throws on a non-zero exit or a timeout. */
export async function runModel(prompt: string, timeoutMs = 10 * 60_000, cli: ModelCliId = modelCli()): Promise<string> {
  // Every CLI but Claude Code starts in an empty folder of its own, so its file tools see nothing.
  const dir = cli === "claude-code" ? null : mkdtempSync(path.join(tmpdir(), "kairos-model-"));
  const outFile = cli === "codex" && dir ? path.join(dir, "answer.txt") : undefined;
  const name = MODEL_CLI_NAME[cli];
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      // On Windows a CLI installed through npm is a .cmd file, which starts through cmd.exe (programs.ts).
      const start = startCommand(modelProgram(cli), modelArgs(cli, outFile));
      const child = spawn(start.file, start.args, { ...start.options, ...(dir ? { cwd: dir } : {}), env: modelEnv(cli), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error(`${name} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      child.stdout.on("data", (b: Buffer) => {
        size += b.length;
        if (size > 20 * 1024 * 1024) child.kill("SIGTERM");
        else out.push(b);
      });
      child.stderr.on("data", (b: Buffer) => err.push(b));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
        else reject(new Error(`${name} exited with ${code}: ${Buffer.concat(err).toString("utf8").slice(0, 500)}`));
      });
      child.stdin.end(cli === "antigravity" ? agyMessage(prompt) : prompt);
    });
    // Codex prints its progress on standard output; the answer alone is in the -o file.
    if (outFile) {
      try {
        return readFileSync(outFile, "utf8");
      } catch {
        return stdout;
      }
    }
    if (cli === "antigravity") return agyAnswer(stdout);
    return stdout;
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
