/**
 * The apps Kairos runs inside (its "host"): Claude Code, the Codex CLI, the Antigravity CLI and the
 * Gemini CLI for Local and the Kit; Claude, ChatGPT and the Gemini app for the connector.
 *
 * The host decides wording (whose assistant the user is talking to, what its approval prompt is
 * called) and, outside this file, how an approval is checked and which UI metadata is sent. Nothing
 * here changes what a tool does or what is saved.
 *
 * The host is read from KAIROS_HOST when it is set (the Kit's installer writes it into each CLI's
 * MCP entry), else guessed from the name the client gives at initialize (clientInfo.name).
 */

export type HostId = "claude-code" | "codex" | "antigravity" | "gemini-cli" | "claude-ai" | "chatgpt" | "gemini-app" | "unknown";

export interface Host {
  id: HostId;
  /** The app, as the user knows it ("Codex", "the Gemini app"). */
  app: string;
  /** The assistant the user talks to, used in "<assistant> is your chief of staff". */
  assistant: string;
  /** Who makes the model. */
  vendor: "anthropic" | "openai" | "google" | "unknown";
  /** A command-line host, where Kairos runs as a local MCP server (Local and the Kit). */
  cli: boolean;
  /** What the host calls the prompt it shows before a tool runs. */
  approvalPrompt: string;
}

export const HOSTS: Record<HostId, Host> = {
  "claude-code": { id: "claude-code", app: "Claude Code", assistant: "Claude", vendor: "anthropic", cli: true, approvalPrompt: "Claude's permission card" },
  codex: { id: "codex", app: "Codex", assistant: "Codex", vendor: "openai", cli: true, approvalPrompt: "Codex's approval prompt" },
  antigravity: { id: "antigravity", app: "Antigravity", assistant: "Gemini", vendor: "google", cli: true, approvalPrompt: "Antigravity's approval prompt" },
  "gemini-cli": { id: "gemini-cli", app: "Gemini CLI", assistant: "Gemini", vendor: "google", cli: true, approvalPrompt: "Gemini CLI's confirmation prompt" },
  "claude-ai": { id: "claude-ai", app: "Claude", assistant: "Claude", vendor: "anthropic", cli: false, approvalPrompt: "Claude's confirmation box" },
  chatgpt: { id: "chatgpt", app: "ChatGPT", assistant: "ChatGPT", vendor: "openai", cli: false, approvalPrompt: "ChatGPT's confirmation" },
  "gemini-app": { id: "gemini-app", app: "the Gemini app", assistant: "Gemini", vendor: "google", cli: false, approvalPrompt: "Gemini's confirmation" },
  unknown: { id: "unknown", app: "your assistant app", assistant: "your assistant", vendor: "unknown", cli: false, approvalPrompt: "your app's approval prompt" },
};

/** The CLI hosts the Kit installs into, in the order the installer offers them. */
export const KIT_HOSTS: HostId[] = ["claude-code", "codex", "antigravity", "gemini-cli"];

/** Host ids accepted in KAIROS_HOST, with a few spellings people type. */
const ALIASES: Record<string, HostId> = {
  claude: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "gemini-cli",
  "gemini-cli": "gemini-cli",
  "claude-ai": "claude-ai",
  chatgpt: "chatgpt",
  openai: "chatgpt",
  "gemini-app": "gemini-app",
};

/** A host id from a user-typed name, or null. */
export function parseHostId(value: string | undefined | null): HostId | null {
  const v = value?.trim().toLowerCase();
  return v ? (ALIASES[v] ?? null) : null;
}

/**
 * The host from the client's own name. Names seen or documented: "claude-code", "claude-ai",
 * "codex-mcp-client", "gemini-cli-mcp-client". Others are matched by the vendor's words. `cli` says
 * which side is asking: a local stdio server (true) or the hosted connector (false), which settles
 * "gemini" and "openai" without a product word.
 */
export function hostFromClientName(name: string | undefined | null, cli: boolean): HostId {
  const n = (name ?? "").toLowerCase();
  if (!n) return "unknown";
  if (/claude[\s_-]?code/.test(n)) return "claude-code";
  if (/codex/.test(n)) return "codex";
  if (/antigravity|\bagy\b/.test(n)) return "antigravity";
  if (/gemini[\s_-]?cli/.test(n)) return "gemini-cli";
  if (/claude|anthropic/.test(n)) return cli ? "claude-code" : "claude-ai";
  if (/chatgpt|openai/.test(n)) return cli ? "codex" : "chatgpt";
  if (/gemini|google/.test(n)) return cli ? "gemini-cli" : "gemini-app";
  return "unknown";
}

/** The host: KAIROS_HOST when it names one, else the client's name. */
export function resolveHost(opts: { env?: Record<string, string | undefined>; clientName?: string | null; cli: boolean }): Host {
  const set = parseHostId(opts.env?.KAIROS_HOST);
  return HOSTS[set ?? hostFromClientName(opts.clientName, opts.cli)];
}

/** "<assistant> is your chief of staff for your job search." for the host. */
export function chiefOfStaffLine(host: Host): string {
  const who = host.id === "unknown" ? "Your assistant" : host.assistant;
  return `${who} is your chief of staff for your job search.`;
}
