import type { ResearchPackage } from './engine.js';
import { datasetTable } from './data.js';

/**
 * The last layer of every researched answer, whatever model wrote it.
 *
 * Models differ wildly in how they handle a research note. Large ones write
 * a clean cited answer. Small and free ones echo the note's headings back
 * ("SOURCES:", "[coverage analysis]"), paste passages with their internal
 * labels, cite ids that do not exist, or return nothing at all — and the old
 * fallback then printed the raw note itself as the reply.
 *
 * So the model's text is never trusted as-is:
 *   1. clean it — strip anything that is the note rather than an answer,
 *      map passage ids to source ids, drop citations to sources that do not
 *      exist and bracketed labels that are not citations;
 *   2. check it — long enough, not raw, cites something when there are
 *      sources to cite;
 *   3. if it fails, compose the answer from the research package itself:
 *      a direct answer, key findings with citations and dates, and what is
 *      not established — the same structure every time, from any model.
 */

/** Lines that belong to the research note, never to an answer. */
const NOTE_LINE =
  /^\s*(?:#{1,4}\s*)?(?:web research gathered for you|live research brief|understood as:|sources:|what the sources say:|how well each part of the question is answered:|possible disagreements:|not found:|how to answer:|evidence passages|coverage of the question|known gaps|possible conflicts)(?![a-z])/i;

/** Instruction lines from the note that a model sometimes repeats verbatim. */
const NOTE_RULE =
  /^\s*[-*]\s*(?:use only the evidence|keep markdown tables compact|prefer primary sources|a source marked repeats|keep jurisdiction|do not call any tools|write for the user|this asks what is happening now|answer directly and concisely|write a structured research report|deliver your answer|critical: never start|use rich markdown hierarchy)/i;

/* The answer-shape template from `answerShape` (engine.ts), copied back as
   content. gemma2:2b wrote "3 to 6 bullets, each one concrete fact…" as its
   only key point, and it went into a PDF that way. */
const TEMPLATE_ECHO =
  /^\s*(?:[-*]|\d+\.)?\s*(?:\*\*[^*]+:\*\*\s*)?(?:\d+\s*(?:to|–|-)\s*\d+ (?:bullets|sentences|steps)|one or two sentences that directly answer|two to four sentences that directly answer|one line, only if|only if something is conflicting|only if any;|numbered, (?:concrete steps|each ending)|the number itself, with its unit|one sentence on what to do|common mistakes or requirements|definitions, revisions or differences|one bullet per option|the gaps, stated plainly|which option fits which need|\(\d+–\d+ rows of|lead with a (?:comprehensive|rich|direct|high-level|crisp)|structure your response|write an authoritative|\(include a markdown table)/i;

/** A source line from the note: "[S3] Title — domain · type · authority 4/5". */
const NOTE_SOURCE = /^\s*\[S\d+\].*\bauthority \d\/5\b/i;
const NOTE_URL_LINE = /^\s{2,}https?:\/\/\S+\s*$/;
const COVERAGE_LINE = /^\s*-\s*Q\d+\s.+→/;

export function looksRaw(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const lines = t.split('\n');
  const noteLines = lines.filter((l) => NOTE_LINE.test(l) || NOTE_RULE.test(l) || NOTE_SOURCE.test(l) || COVERAGE_LINE.test(l) || TEMPLATE_ECHO.test(l)).length;
  if (noteLines >= 2) return true;
  if (/\(passage E\d+/.test(t) && (t.match(/\(passage E\d+/g) ?? []).length >= 3) return true;
  if (/^Here is what was found for\b/i.test(t)) return true;
  if (/^\s*[{[]\s*"/.test(t)) return true; // a JSON dump
  return false;
}

/** Removes the note's traces from an otherwise usable answer. */
export function cleanAnswer(text: string, pkg: ResearchPackage): string {
  const valid = new Set(pkg.sources.filter((s) => s.retrieval !== 'failed').map((s) => s.id));
  const passageToSource = new Map(pkg.evidence.map((e) => [e.id, e.sourceId]));

  let out = text
    .split('\n')
    .filter((l) => !NOTE_LINE.test(l) && !NOTE_RULE.test(l) && !NOTE_SOURCE.test(l) && !NOTE_URL_LINE.test(l) && !COVERAGE_LINE.test(l) && !TEMPLATE_ECHO.test(l))
    .join('\n');

  /* Small models repeat one fact as every bullet, and again as the caveat.
     Each fact is kept once: a line whose words (citations aside) were
     already said goes. */
  const seen = new Set<string>();
  const key = (l: string) => l.replace(/\[S\d+\]/g, '').replace(/^\s*(?:[-*•]|\d+[.)]|\*\*[^*]+:\*\*)\s*/, '').toLowerCase().replace(/[^a-z0-9₹$€£%]+/g, ' ').trim();
  out = out
    .split('\n')
    .filter((l) => {
      if (/^\s*#/.test(l)) return true;
      const k = key(l);
      if (k.length < 12) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .join('\n');

  /* A heading left with nothing under it once the echoes are gone. */
  out = out.replace(/^#{2,4}[ \t]+[^\n]+(?:\n(?:\s*\n)*(?=#{2,4}[ \t]|\s*(?![\s\S]))|(?![\s\S]))/gm, '').trim();

  out = out
    // Strip robotic prefixes like "Answer: ", "**Answer:** ", "Bottom line: ", "**Bottom line:** " at the beginning of the text or lines
    .replace(/^\s*(?:\*\*)?(?:Answer|Bottom line):\s*(?:\*\*)?\s*/i, '')
    .replace(/^([ \t]*)(?:\*\*)?(?:Answer|Bottom line):\s*(?:\*\*)?\s*/gmi, '$1')
    // "(passage E3, 2026-09-24)" labels copied from the note
    .replace(/\s*\(passage E\d+(?:,\s*[\d-]+)?\)/g, '')
    // [E3] → [S1], and [E3 ← S1] → [S1]
    .replace(/\[E(\d+)(?:\s*←\s*(S\d+))?\]/g, (_m, n, s) => (s ? `[${s}]` : passageToSource.has(`E${n}`) ? `[${passageToSource.get(`E${n}`)}]` : ''))
    // "[S1, S3]" → "[S1][S3]"
    .replace(/\[(S\d+(?:\s*,\s*S\d+)+)\]/g, (_m, list: string) => list.split(/\s*,\s*/).map((x) => `[${x}]`).join(''))
    // citations to sources that do not exist
    .replace(/\[(S\d+)\]/g, (m, id) => (valid.has(id) ? m : ''))
    // bracketed labels that are not citations or links: "[coverage analysis]", "[known gaps]"
    .replace(/\s?\[(?!S\d+\])[A-Za-z][A-Za-z ]{2,40}\](?!\()/g, '')
    // an answer that restated "retrieved 2026-09-24" boilerplate
    .replace(/\(retrieved \d{4}-\d{2}-\d{2}[^)]*\)/gi, '')
    // a heading run into the previous line ("…fact. [S1] ### Caveat: …") gets its own line
    .replace(/([^\n#])[ \t]*(#{2,4}[ \t]+[A-Z])/g, '$1\n\n$2')
    // "### Caveat: text" → heading, then the text as its own paragraph
    .replace(/^(#{2,4}[ \t]+[^\n:]{2,40}):[ \t]+(\S[^\n]*)$/gm, '$1\n\n$2')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return out;
}

/** Phrases of an answer that gave up while the research had the data. */
const GAVE_UP = /\b(no (?:specific|current|relevant) (?:data|information|recommendation)|(?:data|information) (?:is |was )?not (?:provided|available)|does not (?:establish|provide)|do not (?:offer|provide|contain|give) (?:a |any )?(?:definitive |clear |direct )?(?:answer|information)|cannot (?:provide|determine|recommend)|not enough (?:data|information)|research brief)\b/i;

function goodEnough(text: string, pkg: ResearchPackage): boolean {
  if (looksRaw(text)) return false;
  if (GAVE_UP.test(text) && ((pkg.datasets?.length ?? 0) > 0 || pkg.evidence.length >= 3)) return false;
  /* A decision answer must weigh options: the shape it was asked for, or at
     least the real markets from the live data by name. */
  if (pkg.plan.intent === 'decision') {
    const sections = ['bottom line', 'strategic summary', 'strategic overview', 'favourable opportunities', 'worth considering', 'be careful', 'risks', 'opportunities', 'data matrix'].filter((h) => text.toLowerCase().includes(h)).length;
    const named = (pkg.datasets?.[0]?.rows ?? []).filter((r) => text.includes(String(r[0]))).length;
    if (sections < 2 && named < 2) return false;
  }
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words < 25) return false;
  /* A short answer with no citations is a guess dressed as research; a
     long, well-formed one without them is still worth keeping — the source
     list is appended either way. */
  const hasSources = pkg.sources.some((s) => s.retrieval !== 'failed');
  if (hasSources && words < 60 && !/\[S\d+\]/.test(text)) return false;
  return true;
}

/** The first one or two sentences of a passage, trimmed to a readable length. */
function lead(text: string, max = 240): string {
  const sentences = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+/g) ?? [text];
  let out = '';
  for (const s of sentences) {
    if ((out + s).length > max && out) break;
    out += s;
    if (out.length > max * 0.6) break;
  }
  out = out.trim() || text.slice(0, max);
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

const day = (iso?: string) => (iso ? iso.slice(0, 10) : '');

const num = (v: unknown) => {
  const n = parseFloat(String(v).replace(/[^\d.+-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * A decision answer built from live data and today's headlines — the shape a
 * good analyst would use: bottom line, where the data points, what looks
 * better, what to be careful with, risks, and how to act.
 */
function composeDecision(pkg: ResearchPackage): string | null {
  const d = pkg.datasets?.[0];
  if (!d) return null;
  const src = pkg.sources.find((s) => s.typeLabel === 'Live market data')?.id;
  const cite = src ? ` [${src}]` : '';
  const rows = d.rows
    .filter((r) => r[0] !== 'USD / INR')
    .map((r) => ({ name: String(r[0]), d1: num(r[3]), w1: num(r[4]), m1: num(r[5]) }))
    .filter((r) => r.m1 !== null);
  if (rows.length < 3) return null;

  const pct = (v: number | null) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`);
  /** Magnitude only, for sentences that already say up or down. */
  const mag = (v: number | null) => (v === null ? '—' : `${Math.abs(v).toFixed(1)}%`);
  const byMonth = [...rows].sort((a, b) => (b.m1 ?? 0) - (a.m1 ?? 0));
  const strong = rows.filter((r) => (r.m1 ?? 0) > 0 && (r.w1 ?? 0) > 0).sort((a, b) => (b.m1 ?? 0) - (a.m1 ?? 0));
  const weak = rows.filter((r) => (r.m1 ?? 0) < 0 && (r.w1 ?? 0) <= 0).sort((a, b) => (a.m1 ?? 0) - (b.m1 ?? 0));
  const turning = rows.filter((r) => (r.m1 ?? 0) < 0 && (r.w1 ?? 0) > 1);
  const heads = pkg.sources.filter((s) => s.retrieval === 'headline').slice(0, 4);

  const lines: string[] = [];
  lines.push(
    `**Bottom line:** ${d.summary} ` +
    (strong.length
      ? `Momentum is currently with ${strong.slice(0, 3).map((r) => r.name).join(', ')}; `
      : 'Few markets are rising on both the weekly and monthly view; ') +
    (weak.length ? `${weak.slice(0, 3).map((r) => r.name).join(', ')} ${weak.length === 1 ? 'is' : 'are'} under pressure.` : 'nothing is falling on both views.') +
    ` Treat this as where to look closer, not what to buy.${cite}`,
    '',
    '### Where the data points',
    '',
    `- **Strongest (1 month):** ${byMonth.slice(0, 3).map((r) => `${r.name} ${pct(r.m1)}`).join(', ')}${cite}`,
    `- **Weakest (1 month):** ${byMonth.slice(-3).reverse().map((r) => `${r.name} ${pct(r.m1)}`).join(', ')}${cite}`,
    '',
    '### Worth considering',
    '',
  );
  if (strong.length) {
    for (const r of strong.slice(0, 4)) lines.push(`- **${r.name}** — up ${mag(r.m1)} over the month and ${mag(r.w1)} this week: a trend that is holding.${cite}`);
  } else {
    lines.push('- Nothing is rising on both the weekly and monthly view — a market where waiting and buying in stages is safer than a lump sum.');
  }
  for (const r of turning.slice(0, 2)) lines.push(`- **${r.name}** — down ${mag(r.m1)} over the month but up ${mag(r.w1)} this week: possibly turning, worth watching.${cite}`);
  lines.push('', '### Be careful with', '');
  if (weak.length) {
    for (const r of weak.slice(0, 4)) lines.push(`- **${r.name}** — down ${mag(r.m1)} over the month and ${mag(r.w1)} this week: the fall has not stopped yet.${cite}`);
  } else {
    lines.push('- No market is falling on both views right now.');
  }
  if (heads.length) {
    lines.push('', '### Risks to watch', '');
    for (const h of heads) lines.push(`- ${h.title} — ${h.domain}${h.published ? `, ${day(h.published)}` : ''} [${h.id}]`);
  }
  lines.push(
    '', '### How to act on it', '',
    '- Match the choice to your time horizon: money you need within 1–2 years does not belong in the most volatile of these.',
    '- Enter in stages (SIP or monthly tranches) rather than all at once while markets are this uneven.',
    '- Spread across more than one of the markets above, and review the mix every few months.',
  );
  return lines.join('\n');
}

/** An answer built from the package alone, for when the model's text is unusable. */
export function composeFromPackage(pkg: ResearchPackage): string {
  if (pkg.plan.intent === 'decision') {
    const decision = composeDecision(pkg);
    if (decision) return decision;
  }
  const byId = new Map(pkg.sources.map((s) => [s.id, s]));
  const lines: string[] = [];

  if (pkg.plan.trending) {
    const heads = pkg.sources.filter((s) => s.retrieval === 'headline').slice(0, 10);
    const topic = pkg.plan.topic || 'the news';
    lines.push(`Here's what's happening in ${topic} right now:`, '');
    for (const s of heads) {
      lines.push(`- **${s.title.replace(/\s*\(\d+ points on Hacker News\)/, '')}** — ${s.domain}${s.published ? `, ${day(s.published)}` : ''} [${s.id}]`);
    }
    const reads = pkg.evidence.filter((e) => byId.get(e.sourceId)?.retrieval !== 'headline').slice(0, 3);
    if (reads.length) {
      lines.push('', '### More detail', '');
      for (const e of reads) lines.push(`- ${lead(e.text)} [${e.sourceId}]`);
    }
    return lines.join('\n');
  }

  /* One finding per source, strongest first, so the list is not five
     passages from the same page. */
  const seen = new Set<string>();
  const findings = [...pkg.evidence]
    .sort((a, b) => b.score - a.score)
    .filter((e) => (seen.has(e.sourceId) ? false : (seen.add(e.sourceId), true)))
    .slice(0, pkg.mode === 'deep' ? 7 : 5);

  if (!findings.length) {
    return `I couldn't find reliable sources that answer "${pkg.plan.core}" right now. ` +
      'Try rephrasing, turning on Deep research, or asking about a more specific part of it.';
  }

  const top = findings[0];
  lines.push('### Overview', '', `${lead(top.text, 320)} [${top.sourceId}]`, '');
  if (findings.length > 1) {
    lines.push('### Key Insights & Verified Findings', '');
    for (const e of findings.slice(1)) {
      const s = byId.get(e.sourceId);
      lines.push(`- ${lead(e.text)} [${e.sourceId}]${s?.published ? ` _(${day(s.published)})_` : ''}`);
    }
  }

  // Add structured evidence summary table if sources exist
  const validSources = pkg.sources.filter((s) => s.retrieval !== 'failed').slice(0, 6);
  if (validSources.length >= 2) {
    lines.push('', '### Evidence & Sources Matrix', '');
    lines.push('| Ref | Source / Domain | Type | Coverage |');
    lines.push('|---|---|---|---|');
    for (const s of validSources) {
      const title = s.title ? s.title.replace(/[[\]|]/g, ' ').slice(0, 35) : s.domain;
      lines.push(`| [${s.id}] | ${title} (${s.domain}) | ${s.typeLabel} | Authority ${s.authority}/5 |`);
    }
  }

  const open = pkg.coverage.filter((c) => c.status === 'INSUFFICIENT_EVIDENCE');
  const conflicts = pkg.conflicts;
  if (conflicts.length) {
    lines.push('', '### Discrepancies & Conflicting Data', '');
    for (const c of conflicts) lines.push(`- **${c.topic}**: ${c.values.map((v) => `${v.value} [${v.sourceId}]`).join(' vs ')} — check definitions or reporting periods.`);
  }
  if (open.length) {
    lines.push('', '### Unverified Points & Gaps', '');
    for (const c of open) lines.push(`- ${c.question}`);
  }
  return lines.join('\n');
}

/**
 * The researched answer the user sees: the model's own answer when it is
 * good, cleaned of any trace of the research note; otherwise one composed
 * from the package.
 */
export function finalizeResearchAnswer(text: string, pkg: ResearchPackage): { text: string; composed: boolean } {
  const cleaned = cleanAnswer(text, pkg);
  const ok = goodEnough(cleaned, pkg);
  const body = ok ? cleaned : composeFromPackage(pkg);
  return { text: withData(body, pkg) + disclaimerFor(pkg), composed: !ok };
}

/**
 * Live data tables, placed by code under the answer's first section.
 * A model asked to copy twenty numbers gets some wrong; this cannot.
 */
function withData(body: string, pkg: ResearchPackage): string {
  const sets = pkg.datasets ?? [];
  if (!sets.length) return body;
  const tables = sets
    .filter((d) => !d.rows.slice(0, 3).every((r) => body.includes(String(r[0])) && body.includes(String(r[2]))))
    .map((d) => {
      const src = pkg.sources.find((s) => s.typeLabel === 'Live market data');
      return datasetTable(d, src?.id);
    });
  if (!tables.length) return body;
  /* After the opening paragraph ("Bottom line" / "Answer"), before the first heading. */
  const cut = body.search(/\n#{2,4}\s/);
  return cut > 0
    ? `${body.slice(0, cut).trimEnd()}\n\n${tables.join('\n\n')}\n${body.slice(cut)}`
    : `${body}\n\n${tables.join('\n\n')}`;
}

/** Money, health and legal decisions carry a one-line reminder of what this is. */
function disclaimerFor(pkg: ResearchPackage): string {
  const advisory = pkg.plan.intent === 'decision' || pkg.plan.intent === 'legal';
  if (!advisory) return '';
  const sectors = pkg.plan.sectors;
  const what = sectors.includes('finance') ? 'financial advice — markets move and past performance does not guarantee returns'
    : sectors.includes('health') ? 'medical advice — check with a doctor before acting on it'
    : sectors.includes('law') ? 'legal advice — for your own situation, ask a qualified lawyer'
    : '';
  return what ? `\n\n> _General information from public sources, not personalised ${what}._` : '';
}
