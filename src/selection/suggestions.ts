/**
 * Starter questions for a selected passage.
 *
 * Chosen from what the passage actually is, because the same four chips under
 * every selection are wallpaper — the user stops reading them by the third
 * time and they cost a row of vertical space forever. A code block earns
 * "Explain this code"; an architecture decision earns "What are the
 * trade-offs?"; a claim about the world earns "Is this accurate?".
 *
 * Classification is deliberately shallow. These are prompts to start from, not
 * a routing decision — being wrong costs the user one unhelpful chip, so a
 * regex is the right amount of machinery.
 */

export type SelectionKind =
  | 'code'
  | 'command'
  | 'architecture'
  | 'decision'
  | 'data'
  | 'claim'
  | 'prose';

const CODE_FENCE = /```|\bfunction\b|\bconst\b|\breturn\b|=>|;\s*$|\bclass\s+\w+|\bimport\s+|\bdef\s+\w+\(/;
const SHELL = /^\s*(?:\$|>|npm |npx |yarn |pnpm |git |docker |cd |curl |sudo |pip )/m;
const ARCHITECTURE =
  /\b(architecture|architectural|schema|pipeline|topology|layer|service|microservice|monolith|scal(?:e|ing|able)|throughput|latency|cache|caching|queue|index(?:ing)?|shard|replica|migration|deploy(?:ment)?|infrastructure)\b/i;
const DECISION =
  /\b(use|choose|chose|prefer|instead of|rather than|because|so that|trade-?off|decision|we should|opt for|switch to|move to|adopt)\b/i;
const TABLE = /\|.*\|/;
const NUMERIC = /\b\d+(?:\.\d+)?\s*(?:%|ms|s\b|kb|mb|gb|tb|x\b|req\/s|rps)/i;
const CLAIM =
  /\b(is|are|was|were|supports?|requires?|cannot|can't|does not|doesn't|always|never|must|only|guarantees?|ensures?)\b/i;

export function classifySelection(text: string): SelectionKind {
  const t = text.trim();
  if (SHELL.test(t)) return 'command';
  if (CODE_FENCE.test(t)) return 'code';
  if (TABLE.test(t) || NUMERIC.test(t)) return 'data';
  if (ARCHITECTURE.test(t)) return 'architecture';
  /* Checked after architecture: "use SQLite for the local database" is a
     decision, but "shard the write path" is the more specific answer. */
  if (DECISION.test(t)) return 'decision';
  if (CLAIM.test(t)) return 'claim';
  return 'prose';
}

const BY_KIND: Record<SelectionKind, string[]> = {
  code: ['Explain this code', 'What does this return?', 'How would I test this?', 'Any bugs here?'],
  command: ['What does this command do?', 'Is this safe to run?', 'Explain each flag'],
  architecture: [
    'Why this architecture?',
    'What are the trade-offs?',
    'How does this scale?',
    'What breaks first?',
  ],
  decision: ['Why this choice?', 'What are the alternatives?', 'What are the trade-offs?'],
  data: ['What do these numbers mean?', 'Is this significant?', 'Compare these'],
  claim: ['Is this accurate?', 'What is the evidence?', 'When is this not true?'],
  prose: ['Explain this', 'Why does this matter?', 'Give me an example', 'Simplify this'],
};

/** Fills out a short list without repeating what is already there. */
const GENERAL = ['Explain this', 'Simplify this', 'Give me an example', 'Why does this matter?'];

export function suggestionsFor(text: string, opts?: { inProject?: boolean }): string[] {
  const kind = classifySelection(text);
  const out = [...BY_KIND[kind]];

  /* Inside a project the most useful question is almost always the one that
     ties the passage back to the actual codebase, so it leads. */
  if (opts?.inProject) {
    out.unshift('How does this apply to my project?');
  }

  for (const g of GENERAL) {
    if (out.length >= 4) break;
    if (!out.includes(g)) out.push(g);
  }

  return out.slice(0, 4);
}
