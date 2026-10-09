/**
 * Asking back — the way Claude asks for context before guessing.
 *
 * When a request is missing something that would change the result (which
 * account, which file, what tone, how long, for whom), the model calls this
 * with ONE short question and a few likely answers. The turn ends there: the
 * question is shown with the answers as one-tap choices and spoken aloud, and
 * the user's reply comes back as the next message — with the question in the
 * history, so the model picks up exactly where it stopped.
 *
 * The specialist loop intercepts the call (see agents/specialist.ts); `run`
 * below only exists so the tool has a registry entry and a schema.
 */

export interface AskUserArgs {
  question: string;
  options?: { label: string; description?: string }[];
}

export interface AskedQuestion {
  question: string;
  choices: { id: string; label: string; detail?: string }[];
}

export const ASK_USER_SCHEMA = {
  type: 'object',
  properties: {
    question: {
      type: 'string',
      description:
        'One short, specific question — the single thing you most need to know. ' +
        'Phrase it the way a person would ask, e.g. "Who is the email to?"',
    },
    options: {
      type: 'array',
      description:
        '2 to 4 likely answers, most likely first. The user can always answer ' +
        'something else in their own words, so do not add an "Other" option.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'The answer itself, 1–5 words.' },
          description: { type: 'string', description: 'Optional: what choosing this means, one short line.' },
        },
        required: ['label'],
      },
    },
  },
  required: ['question'],
} as const;

/** Cleans what the model sent into something safe to show and speak. */
export function toAsked(raw: unknown): AskedQuestion | null {
  const a = (raw ?? {}) as Partial<AskUserArgs>;
  const question = String(a.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!question) return null;
  const seen = new Set<string>();
  const choices = (Array.isArray(a.options) ? a.options : [])
    .map((o, i) => {
      const label = String((o as any)?.label ?? o ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const detail = String((o as any)?.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      return { id: `opt${i + 1}`, label, ...(detail ? { detail } : {}) };
    })
    .filter((c) => c.label && !/^other\b/i.test(c.label) && !seen.has(c.label.toLowerCase()) && seen.add(c.label.toLowerCase()))
    .slice(0, 4);
  return { question: /[?？]$/.test(question) ? question : `${question}?`, choices };
}

/**
 * A question asked in prose, by a model that cannot call tools.
 *
 * Recognised only in its clear shape — a reply whose last paragraph asks a
 * question and which lists two to four short answers — so an ordinary reply
 * that happens to contain a list and a question is left alone.
 */
export function askedInProse(text: string): AskedQuestion | null {
  const t = text.trim();
  if (!t || t.length > 900) return null;
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const items: string[] = [];
  let question = '';
  for (const line of lines) {
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.{1,70})$/);
    if (item) { items.push(item[1].replace(/\*\*/g, '').replace(/[.;,]$/, '').trim()); continue; }
    if (/\?\s*$/.test(line)) question = line.replace(/\*\*/g, '');
  }
  if (!question || items.length < 2 || items.length > 4) return null;

  /* Greetings and general conversational pleasantries are not task questions.
     Clarification choices must be based on actual task context. */
  const GREETING_RE = /^(?:hi\b|hello\b|hey\b|how\s+can\s+i\s+help|what\s+can\s+i\s+do|how\s+may\s+i\s+assist|what\s+would\s+you\s+like\s+to\s+do|good\s+(?:morning|afternoon|evening))/i;
  if (GREETING_RE.test(question.trim())) return null;

  /* The question has to be where a question-back sits: at the end, or right
     before the list of answers. */
  const qi = lines.findIndex((l) => l.replace(/\*\*/g, '') === question);
  const firstItem = lines.findIndex((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l));
  const endsOnList = /^(?:[-*•]|\d+[.)])\s+/.test(lines[lines.length - 1]);
  const questionLast = qi === lines.length - 1;
  const questionThenList = qi === firstItem - 1 && endsOnList;
  if (!questionLast && !questionThenList) return null;
  return toAsked({ question, options: items.map((label) => ({ label })) });
}

export async function runAskUser(args: AskUserArgs): Promise<string> {
  const asked = toAsked(args);
  return JSON.stringify(asked ? { success: true, asked: true, ...asked } : { success: false, error: 'A "question" is required.' });
}
