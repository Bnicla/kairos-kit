/**
 * A client that answers its own confirmation box, without showing it to the user.
 *
 * Measured on 25 November 2026 in the Claude desktop app (Code tab, Claude Code 2.1.330): Claude Code runs there in
 * print mode, declares elicitation, and answers every elicitation "decline" by itself in 4 to 8 ms (its log:
 * "Elicitation request received in print mode"). Such an answer is not the user's. The client's box is still asked
 * first; only an answer other than "accept" that came back faster than a person can read and click (FAST_MS) is taken
 * as the client answering by itself, and from then on the other way is asked (the local server: Claude's permission
 * card, lib/pending-confirm.ts; the connector: its approval card or the chat).
 */
import type { Confirmer, ElicitResult } from "./record-confirm";

/** An answer faster than this did not come from a person. */
export const FAST_MS = 1000;

/** What a server remembers of its client between calls. */
export interface ClientState {
  /** The client answered a confirmation by itself, without showing it: ask the other way from now on. */
  answersAlone?: boolean;
  /** How fast it answered. */
  ms?: number;
}

/**
 * The client's confirmation first; `other` once the client turns out to answer by itself. Where there is no other
 * way, the client's answer is kept, with a note saying that the client answered without asking the user.
 */
export function withFallback(client: Confirmer, other: Confirmer | null, state: ClientState, now: () => number = Date.now, fastMs = FAST_MS): Confirmer {
  const useOther = () => Boolean(other && (state.answersAlone || !client.supportsElicitation()));
  return {
    supportsElicitation: () => client.supportsElicitation() || Boolean(other),
    get box() {
      return useOther() ? other!.box : client.box;
    },
    get noChoice() {
      return useOther() ? other!.noChoice : client.noChoice;
    },
    elicit: async (params) => {
      if (useOther()) return other!.elicit(params);
      const t0 = now();
      const r: ElicitResult = await client.elicit(params);
      const ms = now() - t0;
      if (r.action === "accept" || ms >= fastMs) return r;
      state.answersAlone = true;
      state.ms = ms;
      if (other) return other.elicit(params);
      return { ...r, note: `Claude Code answered the confirmation by itself in ${ms} ms without showing it to you (the Claude desktop app's Code tab does this), and Kairos has no other way to ask you here` };
    },
  };
}
