// Coding tools the command can start with its pick: which providers' models each one runs, under
// which ids, which efforts it takes, and the exact flags, environment variables or settings that
// set them. Every flag here is from the tool's own documentation (docs/PROVIDERS.md, with links,
// checked TOOLS_CHECKED); where the documentation is silent, `verified` is false and the command
// says so with the answer.

import type { Effort } from '../core/models'
import type { ProviderId } from '../core/providers'

export const TOOLS_CHECKED = '2026-12-13'

export type ToolId = 'claude' | 'codex' | 'agy' | 'copilot' | 'aider' | 'cline' | 'kiro' | 'opencode'
export const TOOL_IDS: readonly ToolId[] = ['claude', 'codex', 'agy', 'copilot', 'aider', 'cline', 'kiro', 'opencode']

export interface ToolProvider {
  /** The model ids the tool offers for this provider, as the provider's API names them; null: any. */
  models: readonly string[] | null
  /** The tool's name for a model, from the provider's API id. */
  id: (apiId: string) => string
  /** False where the tool's documentation does not show this provider or these ids. */
  verified: boolean
  /** Shown with the answer when there is something to check. */
  note?: string
}

export interface Tool {
  id: ToolId
  name: string
  /** The command to run. */
  bin: string
  /** How to get it: the install command, or the page with the tool's own install instructions. */
  install: string
  /** Efforts the tool's flag accepts. */
  efforts: readonly Effort[]
  /** Provider used when none is given. */
  defaultProvider: ProviderId
  providers: Partial<Record<ProviderId, ToolProvider>>
  /** The flags, ready for `<bin> $(modelmancer route --tool … --format args "…")`. */
  args: (provider: ProviderId, model: string, effort: Effort) => string
  /** Environment variables, where the tool reads the model or effort from them. */
  env?: (provider: ProviderId, model: string, effort: Effort) => { text: string; complete: boolean }
  /** A settings file, where the tool documents one. */
  config?: (provider: ProviderId, model: string, effort: Effort) => { file: string; text: string; complete: boolean }
  /** Shown once with every answer for this tool. */
  note?: string
}

const ALL: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const same = (x: string) => x
const CLAUDE_ALL = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']
const CLAUDE_NO_FABLE = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']

/**
 * Antigravity CLI's label for a Gemini model, as its settings.json saves it, or null where the
 * documentation (antigravity.google/docs/models, checked 2026-12-13) gives none. Gemini 4 Neon's
 * labels carry the thinking level: Low, Medium, High, Extra (xhigh, the `gemini-4-neon-xhigh` slug).
 */
export function agyLabel(model: string, effort: Effort): string | null {
  if (model === 'gemini-4-neon') return `Gemini 4 Neon (${effort === 'low' ? 'Low' : effort === 'medium' ? 'Medium' : effort === 'high' ? 'High' : 'Extra'})`
  return ({ 'gemini-4-carbon': 'Gemini 4 Carbon', 'gemini-4-hydrogen': 'Gemini 4 Hydrogen', 'gemini-3.8-flash': 'Gemini 3.8 Flash' } as Record<string, string>)[model] ?? null
}

/** Where a value goes in a provider/model string: the tool's own provider prefix. */
const prefixed = (prefix: string) => (id: string) => `${prefix}/${id}`

export const TOOLS: Record<ToolId, Tool> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    install: 'npm install -g @anthropic-ai/claude-code',
    efforts: ALL,
    defaultProvider: 'anthropic',
    providers: { anthropic: { models: CLAUDE_ALL, id: same, verified: true } },
    args: (_p, m, e) => `--model ${m} --effort ${e}`,
    env: (_p, m, e) => ({ text: `ANTHROPIC_MODEL=${m}\nCLAUDE_CODE_EFFORT_LEVEL=${e}`, complete: true }),
    // Claude Code's settings.json has a `model` setting (code.claude.com/docs/en/settings); the effort goes with the flags.
    config: (_p, m) => ({ file: '~/.claude/settings.json (or .claude/settings.json in the repository)', text: JSON.stringify({ model: m }, null, 2), complete: false }),
  },
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    bin: 'codex',
    install: 'npm install -g @openai/codex',
    efforts: ALL,
    defaultProvider: 'openai',
    providers: { openai: { models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'], id: same, verified: true } },
    args: (_p, m, e) => `-m ${m} -c model_reasoning_effort=${e}`,
    config: (_p, m, e) => ({ file: '~/.codex/config.toml (or a profile, codex -p <name>)', text: `model = "${m}"\nmodel_reasoning_effort = "${e}"`, complete: true }),
  },
  agy: {
    id: 'agy',
    name: 'Antigravity CLI',
    bin: 'agy',
    install: 'https://antigravity.google/cli (its own install instructions)',
    efforts: ALL,
    defaultProvider: 'google',
    providers: { google: { models: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'], id: same, verified: true, note: 'agy lists its model ids with `agy models`' } },
    args: (_p, m, e) => `--model ${m} --effort ${e}`,
    // settings.json saves the model by its label (antigravity.google/docs/cli/reference, checked 2026-12-13).
    config: (_p, m, e) => {
      const label = agyLabel(m, e)
      return { file: '~/.gemini/antigravity-cli/settings.json', text: JSON.stringify({ model: label ?? m }), complete: !!label && m === 'gemini-4-neon' }
    },
    note: 'agy also runs Claude Opus 5.5 and Sonnet 5.5, but its documentation gives only their labels (such as "Claude Opus 5.5 (High)"), no ids for the command line, so the command picks among Gemini models',
  },
  copilot: {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    bin: 'copilot',
    install: 'npm install -g @github/copilot',
    efforts: ALL,
    defaultProvider: 'anthropic',
    providers: {
      // Copilot names Claude models with a dot: claude-sonnet-5.5.
      anthropic: { models: CLAUDE_NO_FABLE, id: (x) => x.replace(/-(\d+)-(\d+)$/, '-$1.$2'), verified: true },
      openai: { models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'], id: same, verified: true, note: 'Copilot offers GPT-6.2 Astra, not 6.3; Astra 6.2 has no table entry yet, so it is not picked' },
      google: { models: ['gemini-3.8-flash', 'gemini-4-hydrogen'], id: same, verified: true },
    },
    args: (_p, m, e) => `--model=${m} --effort=${e}`,
    env: (_p, m) => ({ text: `COPILOT_MODEL=${m}`, complete: false }),
    config: (_p, m, e) => ({ file: '~/.copilot/settings.json (or .github/copilot/settings.json in the repository)', text: JSON.stringify({ model: m, effortLevel: e }, null, 2), complete: true }),
  },
  aider: {
    id: 'aider',
    name: 'Aider',
    bin: 'aider',
    install: 'python -m pip install aider-install && aider-install',
    // Aider documents low, medium and high for --reasoning-effort.
    efforts: ['low', 'medium', 'high'],
    defaultProvider: 'anthropic',
    providers: {
      anthropic: { models: CLAUDE_ALL, id: prefixed('anthropic'), verified: true, note: 'aider documents --reasoning-effort for OpenAI models; for others it is passed through with --no-check-model-accepts-settings' },
      openai: { models: null, id: prefixed('openai'), verified: true },
      google: { models: null, id: prefixed('gemini'), verified: true, note: 'aider documents --reasoning-effort for OpenAI models; for others it is passed through with --no-check-model-accepts-settings' },
      xai: { models: null, id: prefixed('xai'), verified: true, note: 'aider documents --reasoning-effort for Grok 3 Mini only; for Grok 4.7 it is passed through with --no-check-model-accepts-settings' },
      deepseek: { models: null, id: prefixed('deepseek'), verified: true, note: 'aider documents --reasoning-effort for OpenAI models; for others it is passed through with --no-check-model-accepts-settings' },
      mistral: { models: null, id: prefixed('mistral'), verified: false, note: 'aider documents Mistral without a model prefix; mistral/ is LiteLLM\'s, check with `aider --list-models mistral`' },
    },
    args: (p, m, e) => `--model ${m} --reasoning-effort ${e}${p === 'openai' ? '' : ' --no-check-model-accepts-settings'}`,
    env: (_p, m, e) => ({ text: `AIDER_MODEL=${m}\nAIDER_REASONING_EFFORT=${e}`, complete: true }),
    config: (_p, m, e) => ({ file: '.aider.conf.yml (repository root or home)', text: `model: ${m}\nreasoning-effort: ${e}`, complete: true }),
  },
  cline: {
    id: 'cline',
    name: 'Cline CLI',
    bin: 'cline',
    install: 'npm install -g cline',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultProvider: 'anthropic',
    providers: {
      anthropic: { models: CLAUDE_ALL, id: same, verified: true },
      openai: { models: null, id: same, verified: true },
      google: { models: null, id: same, verified: true },
    },
    args: (p, m, e) => `-P ${p === 'openai' ? 'openai-native' : p === 'google' ? 'gemini' : 'anthropic'} -m ${m} --thinking ${e}`,
    note: 'cline runs without asking for approval by default; add --auto-approve false to keep approvals',
  },
  kiro: {
    id: 'kiro',
    name: 'Kiro CLI',
    bin: 'kiro-cli',
    install: 'https://cli.kiro.dev (its own install instructions)',
    efforts: ALL,
    defaultProvider: 'anthropic',
    providers: {
      anthropic: { models: CLAUDE_NO_FABLE, id: same, verified: false },
      openai: { models: ['gpt-6-luna'], id: same, verified: false },
      xai: { models: ['grok-4.7'], id: same, verified: false },
    },
    args: (_p, m, e) => `chat --model ${m} --effort ${e}`,
    note: 'Kiro documents display names, not model ids: check the id with `kiro-cli chat --list-models`',
  },
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    bin: 'opencode',
    install: 'https://opencode.ai (its own install instructions)',
    efforts: ALL,
    defaultProvider: 'anthropic',
    providers: {
      anthropic: { models: CLAUDE_ALL, id: prefixed('anthropic'), verified: true },
      openai: { models: null, id: prefixed('openai'), verified: true },
      google: { models: null, id: prefixed('google'), verified: false, note: 'provider id from the models.dev catalog; not shown in OpenCode\'s docs' },
      xai: { models: null, id: prefixed('xai'), verified: false, note: 'provider id from the models.dev catalog; not shown in OpenCode\'s docs' },
      mistral: { models: null, id: prefixed('mistral'), verified: false, note: 'provider id from the models.dev catalog; not shown in OpenCode\'s docs' },
      deepseek: { models: null, id: prefixed('deepseek'), verified: false, note: 'provider id from the models.dev catalog; not shown in OpenCode\'s docs' },
    },
    // The variant after # carries the effort; the documented form is for `opencode run`.
    args: (_p, m, e) => `--model ${m}#${e}`,
    config: (_p, m) => ({ file: 'opencode.json (project) or ~/.config/opencode/opencode.json', text: JSON.stringify({ model: m }), complete: false }),
    note: 'the documented form is `opencode run --model provider/model#variant "…"`; a variant the model does not have is an error',
  },
}

/** The tool's name for a provider's model, or null when the tool does not offer it. */
export function toolModelId(tool: Tool, provider: ProviderId, apiId: string): string | null {
  const p = tool.providers[provider]
  if (!p || (p.models && !p.models.includes(apiId))) return null
  return p.id(apiId)
}
