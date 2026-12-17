// NOT "server-only": imported by both the Next app and any tsx context.
/**
 * A headless model call for the dashboard's actions (scoring, résumé, letter, autofill mapping).
 * Kept under its old name; the call itself goes through the CLI the Kit was installed for
 * (lib/model-cli.ts): Claude Code by default, or Codex, Antigravity or Gemini CLI.
 */
import { modelArgs, runModel } from "./model-cli";

/** Claude Code's arguments for a headless call (no tools, no MCP servers, no saved session). */
export const CLAUDE_ARGS = modelArgs("claude-code");

/** Run a headless prompt and return its text. Throws on a non-zero exit or a timeout. */
export async function runClaude(prompt: string, timeoutMs = 10 * 60_000): Promise<string> {
  return runModel(prompt, timeoutMs);
}
