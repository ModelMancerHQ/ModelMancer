// Delegation policy (feature): when to hand work to helper agents and how, so the main
// conversation stays small (every request rereads it) while nothing important gets lost.
// Evidence: Opus orchestrating Sonnet workers matched Opus alone at about one-third less cost;
// for a single dependent chain, one model alone was ahead in every case measured (Anthropic cost
// guide, Dec 2026). So: delegate selectively, never always.

import { APP_BRIEF } from './kinds'

const policyText = (helper: string, models: string, copies = ''): string => `ModelMancer delegation policy (cost-aware, quality-first):
Delegate to a helper agent (${helper}) when the work is:
- exploring or searching the codebase, building inventories, reading many files;
- running tests, builds or CI and digging through long logs or output;
- independent pieces that can run in parallel;
- a review with fresh eyes, or a hard side question that needs deep reasoning.
Keep the work in this conversation when it is:
- a chain of steps that depend on each other or edit the same files;
- a small edit or quick fix (fewer than about three steps);
- something that needs this conversation's history or a decision being discussed now.
Every helper agent brief states: the goal; the relevant files and paths; decisions already made and constraints; what done looks like and how to verify it. Ask helpers to report conclusions, changed files and open issues concisely, not raw output.
Before you build on a helper's report, confirm its main claim: open one file it names, look at the diff, or run the check.
${copies}${models}`

/** Claude Code can also start a copy of the conversation ("fork"), which always runs on the conversation's model. */
const COPIES = 'For searches, logs, inventories and independent pieces start a named helper (Explore, general-purpose or a fitting one), not a fork: a fork carries this whole conversation and always runs on its model. Fork only when the work cannot be briefed without this conversation.\n'

/** The coding tools that start helper agents and whose helpers ModelMancer gives a model. */
export type DelegatingTool = 'claude-code' | 'opencode'

/**
 * The delegation policy as each tool's model reads it: the same rules everywhere, in the words of
 * that tool (how it starts a helper, and who sets the helper's model). Gemini CLI, the proxy and
 * `modelmancer route` get none: see docs/ARCHITECTURE.md (Delegation policy per tool).
 */
export function delegationPolicyFor(tool: DelegatingTool): string {
  return tool === 'opencode'
    ? policyText('a subagent', "ModelMancer picks the model for each helper from its brief.")
    : policyText('Agent tool', 'Do not set a model on the Agent tool yourself; ModelMancer picks the model for each helper from its job.', COPIES)
}

/** Claude Code's copy of the policy. */
export const DELEGATION_POLICY = delegationPolicyFor('claude-code')

/** How the footer below begins: a brief is read without it. */
export const FOOTER_MARK = '\n\n(ModelMancer: when you finish'

/** Appended to a helper agent's brief so its report stays short (the other coding tools; in Claude Code, ModelMancer Pro). */
export const RESULT_FOOTER = FOOTER_MARK + ', report concisely: conclusions, files changed with paths, open issues and how you verified. No raw logs or long file dumps.)'

export interface BriefCheck {
  ok: boolean
  missing: string[]
}

const BRIEF_SCAN_CHARS = 4000

/** Checks that a brief for an agent that builds carries what it needs to work without the conversation. */
export function checkBrief(prompt: string, job: string): BriefCheck {
  if ((job !== 'build' && job !== 'review') || APP_BRIEF.test(prompt)) return { ok: true, missing: [] }
  // Briefs can hold pasted blobs: look at the start only, which keeps every check linear and cheap.
  prompt = prompt.slice(0, BRIEF_SCAN_CHARS)
  const missing: string[] = []
  if (prompt.length < 200) missing.push('enough detail (the brief is very short)')
  if (!/[\w-]{1,80}\/[\w./-]{1,200}|\b[\w-]{1,80}\.[a-z]{1,5}\b(?!\.)|`[^`\n]{1,200}`/i.test(prompt)) missing.push('relevant files or paths')
  if (!/\b(done|finish|complete|success|verify|test|pass|accept|should (now )?(work|return|show))/i.test(prompt)) missing.push('what done looks like or how to verify')
  return { ok: missing.length === 0, missing }
}
