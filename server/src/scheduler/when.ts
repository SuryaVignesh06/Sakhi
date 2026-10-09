import { isTaskRequest, stripSofteners } from '../agents/triage.js';

/**
 * "Tomorrow at 9am register me for the hackathon on devfolio."
 *
 * Reads a message for a time and a thing to do at it. Deliberately narrow:
 * scheduling something the user meant to happen NOW is a worse failure than
 * running something now they meant for later, because the second one they
 * see immediately. So a schedule is only read when
 *
 *   - the time is at the very start or the very end of the message,
 *   - the time is unambiguous ("at 5" alone is not; "at 5pm" is), and
 *   - what is left is an instruction, not a question.
 *
 * "What's the weather tomorrow" fails the last test; "add a meeting tomorrow
 * at 3pm" is a calendar entry, left to the workspace intent.
 */

export type Repeat = 'daily' | 'weekly' | null;

export interface Schedule {
  kind: 'task' | 'remind';
  /** What to do, with the time phrase removed. */
  instruction: string;
  runAt: Date;
  repeat: Repeat;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const WD = '(?:mon|tue|tues|wed|wednes|thu|thur|thurs|fri|sat|satur|sun)(?:day)?';
const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
const CLOCK = '\\d{1,2}(?:[:.]\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)|\\d{1,2}[:.]\\d{2}|noon|midnight|\\d{1,2}\\s*o\'?clock';

/** One piece of a time phrase. Several may sit side by side. */
const PART =
  `(?:day after tomorrow|today|tonight|tomorrow(?: (?:morning|afternoon|evening|night))?` +
  `|(?:on |next |this )?${WD}(?: (?:morning|afternoon|evening|night))?` +
  `|on \\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MON}|on ${MON} \\d{1,2}(?:st|nd|rd|th)?` +
  `|at (?:${CLOCK})|by (?:${CLOCK})` +
  `|in (?:\\d+|an?|one|two|three|five|ten|fifteen|twenty|thirty) ?(?:minutes?|mins?|hours?|hrs?|days?)` +
  `|every day|daily|every ${WD}|every (?:morning|evening|night))`;
const TIME = `${PART}(?:[\\s,]+(?:and\\s+)?${PART})*`;

const LEADING = new RegExp(`^(?:please\\s+)?(${TIME})[\\s,]+(.+)$`, 'i');
const TRAILING = new RegExp(`^(.+?)[\\s,]+(${TIME})[.!]*$`, 'i');

/** Verbs beyond the triage list that people schedule. */
const ERRAND =
  /^(?:register|sign up|signup|enrol|enroll|apply|book|reserve|submit|fill(?: in| out)?|pay|buy|order|join|renew|post|tweet|reply|message|text|whatsapp|mail|email|check|download|backup|back up|run|start|open|close|shut ?down|restart)\b/i;

/** Things the workspace intent owns: putting an entry on the calendar or a list. */
const WORKSPACE_ENTRY =
  /\b(?:calendar|meeting|appointment|event|to-?do|task list|my tasks|note|notes|alarm|timer)\b/i;

const QUESTION = /^(?:what|whats|what's|when|where|who|why|how|which|is|are|was|will|would|should|could|can|do|does|did)\b|\?\s*$/i;

const WORD_NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30,
};

/**
 * Resolves a time phrase against `now`. Null when there is no usable time in it.
 * Exposed for tests.
 */
export function resolveTime(phrase: string, now = new Date()): { at: Date; repeat: Repeat } | null {
  const p = phrase.toLowerCase().replace(/\s+/g, ' ').trim();
  let repeat: Repeat = null;

  const rel = p.match(/\bin (\d+|an?|one|two|three|five|ten|fifteen|twenty|thirty) ?(minutes?|mins?|hours?|hrs?|days?)\b/);
  if (rel) {
    const n = /^\d+$/.test(rel[1]) ? Number(rel[1]) : WORD_NUM[rel[1]] ?? 1;
    const unit = rel[2].startsWith('d') ? 86_400_000 : rel[2].startsWith('h') ? 3_600_000 : 60_000;
    return { at: new Date(now.getTime() + n * unit), repeat: null };
  }

  const d = new Date(now);
  let dayGiven = false;

  if (/\bday after tomorrow\b/.test(p)) { d.setDate(d.getDate() + 2); dayGiven = true; }
  else if (/\btomorrow\b/.test(p)) { d.setDate(d.getDate() + 1); dayGiven = true; }
  else if (/\b(?:today|tonight)\b/.test(p)) { dayGiven = true; }

  if (/\b(?:every day|daily)\b/.test(p)) repeat = 'daily';

  const wd = p.match(new RegExp(`\\b(every |next |this |on )?(${WD})\\b`));
  if (!dayGiven && wd) {
    const target = WEEKDAYS.findIndex((w) => w.startsWith(wd[2].slice(0, 3)));
    if (target >= 0) {
      let delta = (target - d.getDay() + 7) % 7;
      if (delta === 0 && wd[1]?.trim() !== 'this') delta = 7;
      d.setDate(d.getDate() + delta);
      dayGiven = true;
      if (wd[1]?.trim() === 'every') repeat = 'weekly';
    }
  }

  const md =
    p.match(new RegExp(`\\bon (\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MON})`)) ??
    p.match(new RegExp(`\\bon (${MON}) (\\d{1,2})`));
  if (!dayGiven && md) {
    const [dayStr, monStr] = /^\d/.test(md[1]) ? [md[1], md[2]] : [md[2], md[1]];
    const month = MONTHS.indexOf(monStr.slice(0, 3));
    if (month >= 0) {
      d.setMonth(month, Number(dayStr));
      if (d.getTime() < now.getTime() - 86_400_000) d.setFullYear(d.getFullYear() + 1);
      dayGiven = true;
    }
  }

  let hour: number | null = null;
  let minute = 0;
  const clock = p.match(/\b(?:at|by) (\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|o'?clock)?/);
  if (clock && (clock[2] || clock[3] || dayGiven)) {
    hour = Number(clock[1]);
    minute = Number(clock[2] ?? 0);
    const mer = clock[3]?.replace(/\./g, '');
    if (mer === 'pm' && hour < 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
    /* "tomorrow at 5" with no am/pm: nobody schedules things for 5 in the morning by accident. */
    if (!mer && hour >= 1 && hour <= 6) hour += 12;
  } else if (/\bnoon\b/.test(p)) hour = 12;
  else if (/\bmidnight\b/.test(p)) hour = 0;
  else if (/\bmorning\b/.test(p)) hour = 9;
  else if (/\bafternoon\b/.test(p)) hour = 14;
  else if (/\bevening\b/.test(p)) hour = 18;
  else if (/\b(?:tonight|night)\b/.test(p)) hour = 20;

  if (hour === null && !dayGiven) return null;
  if (hour === null || hour > 23 || minute > 59) {
    if (hour !== null) return null;
    hour = 9;
  }
  d.setHours(hour, minute, 0, 0);

  /* A bare time already gone today means the next one. */
  if (d.getTime() <= now.getTime()) {
    if (!dayGiven || repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else return null;
  }
  return { at: d, repeat };
}

/** A clean instruction: politeness and trailing punctuation off, first letter kept. */
function tidy(s: string): string {
  return stripSofteners(s).replace(/^(?:to\s+)/i, '').replace(/[\s,.!]+$/, '').trim();
}

/**
 * The schedule in a message, or null when it is not one.
 */
export function parseSchedule(message: string, now = new Date()): Schedule | null {
  const raw = message.trim().replace(/\s+/g, ' ');
  if (!raw || raw.length > 400) return null;

  /* "Remind me to call mum at 6pm" / "at 6pm remind me to call mum". */
  const remind = raw.match(/^(?:(?:hey |ok )?sakhi,? )?(?:please )?remind me (?:to |that |about )?(.+)$/i)
    ?? raw.match(new RegExp(`^(${TIME})[\\s,]+remind me (?:to |that |about )?(.+)$`, 'i'));
  if (remind) {
    const body = remind.length === 2 ? remind[1] : `${remind[2]} ${remind[1]}`;
    const t = body.match(TRAILING) ?? body.match(LEADING);
    if (!t) return null;
    const [what, when] = body.match(TRAILING) ? [t[1], t[2]] : [t[2], t[1]];
    const at = resolveTime(when, now);
    if (!at) return null;
    return { kind: 'remind', instruction: tidy(what), runAt: at.at, repeat: at.repeat };
  }

  /* "Schedule a task to X tomorrow at 9" — the word says it outright. */
  const explicit = raw.match(/^(?:please )?schedule (?:a |the |this )?(?:task |job )?(?:to |for |that )?(.+)$/i);
  const body = explicit ? explicit[1] : raw;

  let what: string | null = null;
  let when: string | null = null;
  const lead = body.match(LEADING);
  const trail = body.match(TRAILING);
  if (lead) { when = lead[1]; what = lead[2]; }
  else if (trail) { what = trail[1]; when = trail[2]; }
  if (!what || !when) return null;

  const instruction = tidy(what);
  if (!instruction || QUESTION.test(instruction)) return null;
  if (!explicit && WORKSPACE_ENTRY.test(instruction)) return null;
  if (!explicit && !isTaskRequest(instruction) && !ERRAND.test(instruction)) return null;

  const at = resolveTime(when, now);
  if (!at) return null;
  return { kind: 'task', instruction, runAt: at.at, repeat: at.repeat };
}

/** "today at 5:00 PM", "tomorrow at 9:00 AM", "Fri, Oct 3 at 9:00 AM". */
export function friendlyWhen(d: Date, now = new Date()): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today at ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}
