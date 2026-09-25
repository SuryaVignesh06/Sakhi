import { httpText } from './http.js';

/**
 * Live data for questions that are really about numbers.
 *
 * "Which market should I invest in right now?" cannot be answered from web
 * pages: an article about markets is already stale, and a definition of a
 * securities market (what a small model found last time) says nothing about
 * now. It is answered from prices. This pulls a market snapshot — indices,
 * sectors, gold, oil, currency, crypto — with 1-day, 1-week and 1-month moves,
 * and hands it over as a dataset (research spec §38) that is rendered as a
 * table by code, never retyped by the model, so the numbers are right with
 * any model.
 *
 * Source: Yahoo Finance's public chart endpoint, fetched through the system
 * curl like the search engines (see http.ts).
 */

export interface Dataset {
  id: string;
  title: string;
  columns: string[];
  rows: (string | number)[][];
  asOf: string;
  sourceName: string;
  sourceUrl: string;
  /** One-line reading of the table, computed, for the answer to lead with. */
  summary: string;
}

interface Instrument { symbol: string; label: string; group: string }

const INDIA: Instrument[] = [
  { symbol: '^NSEI', label: 'Nifty 50', group: 'India — broad market' },
  { symbol: '^BSESN', label: 'Sensex', group: 'India — broad market' },
  { symbol: '^NSEMDCP50', label: 'Nifty Midcap 50', group: 'India — broad market' },
  { symbol: '^NSEBANK', label: 'Nifty Bank', group: 'India — sectors' },
  { symbol: '^CNXIT', label: 'Nifty IT', group: 'India — sectors' },
  { symbol: '^CNXPHARMA', label: 'Nifty Pharma', group: 'India — sectors' },
  { symbol: '^CNXAUTO', label: 'Nifty Auto', group: 'India — sectors' },
  { symbol: '^CNXFMCG', label: 'Nifty FMCG', group: 'India — sectors' },
  { symbol: '^CNXMETAL', label: 'Nifty Metal', group: 'India — sectors' },
];
const US: Instrument[] = [
  { symbol: '^GSPC', label: 'S&P 500', group: 'US' },
  { symbol: '^IXIC', label: 'Nasdaq', group: 'US' },
  { symbol: '^DJI', label: 'Dow Jones', group: 'US' },
  { symbol: 'XLK', label: 'US Tech (XLK)', group: 'US sectors' },
  { symbol: 'XLF', label: 'US Financials (XLF)', group: 'US sectors' },
  { symbol: 'XLE', label: 'US Energy (XLE)', group: 'US sectors' },
  { symbol: 'XLV', label: 'US Healthcare (XLV)', group: 'US sectors' },
];
const GLOBAL: Instrument[] = [
  { symbol: 'GC=F', label: 'Gold', group: 'Other assets' },
  { symbol: 'CL=F', label: 'Crude oil', group: 'Other assets' },
  { symbol: 'BTC-USD', label: 'Bitcoin', group: 'Other assets' },
  { symbol: 'INR=X', label: 'USD / INR', group: 'Other assets' },
];

/** Is this a question whose answer is market prices? */
export function wantsMarketData(text: string): boolean {
  return /\b(invest(?:ing|ment)?|stock ?market|share ?market|markets?|nifty|sensex|nasdaq|s&p|dow|stocks?|shares|equit(?:y|ies)|mutual funds?|sectors?|gold price|crude|bitcoin|crypto|portfolio|bull|bear|rally|correction|trading)\b/i.test(text);
}

const pct = (a: number, b: number) => ((b - a) / a) * 100;
const fmtPct = (v: number | null) => (v === null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`);
const fmtNum = (v: number, cur: string) =>
  `${cur === 'INR' ? '₹' : cur === 'USD' ? '$' : ''}${v >= 1000 ? Math.round(v).toLocaleString('en-IN') : v.toFixed(2)}`;

async function chart(inst: Instrument): Promise<{ inst: Instrument; last: number; d1: number | null; w1: number | null; m1: number | null; cur: string; time: number } | null> {
  try {
    const r = await httpText(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(inst.symbol)}?range=1mo&interval=1d`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36', Accept: 'application/json' }, timeoutMs: 6000 }
    );
    if (r.status !== 200) return null;
    const res = JSON.parse(r.body)?.chart?.result?.[0];
    const closes: number[] = (res?.indicators?.quote?.[0]?.close ?? []).filter((c: unknown) => typeof c === 'number');
    const meta = res?.meta ?? {};
    const last = typeof meta.regularMarketPrice === 'number' ? meta.regularMarketPrice : closes[closes.length - 1];
    /* A single data point is a price, not a trend — too thin to compare. */
    if (!last || closes.length < 5) return null;
    const prev = typeof meta.chartPreviousClose === 'number' && closes.length < 2 ? meta.chartPreviousClose : closes[closes.length - 2];
    return {
      inst,
      last,
      d1: prev ? pct(prev, last) : null,
      w1: closes.length >= 6 ? pct(closes[closes.length - 6], last) : null,
      m1: pct(closes[0], last),
      cur: String(meta.currency ?? ''),
      time: Number(meta.regularMarketTime ?? 0) * 1000,
    };
  } catch {
    return null;
  }
}

/** The snapshot for a market question, or null when nothing came back in time. */
export async function marketSnapshot(jurisdiction: string | null): Promise<Dataset | null> {
  const list = jurisdiction === 'US' ? [...US, ...GLOBAL] : [...INDIA, ...GLOBAL, ...US.slice(0, 2)];
  const got = (await Promise.all(list.map(chart))).filter((x): x is NonNullable<typeof x> => x !== null);
  if (got.length < 3) return null;

  const latest = Math.max(...got.map((g) => g.time || 0));
  const ranked = [...got].filter((g) => g.m1 !== null && g.inst.label !== 'USD / INR').sort((a, b) => (b.m1 ?? 0) - (a.m1 ?? 0));
  const best = ranked.slice(0, 2).map((g) => `${g.inst.label} (${fmtPct(g.m1)})`).join(' and ');
  const worst = ranked.slice(-2).reverse().map((g) => `${g.inst.label} (${fmtPct(g.m1)})`).join(' and ');

  return {
    id: 'D1',
    title: 'Market snapshot',
    columns: ['Market', 'Group', 'Last', '1 day', '1 week', '1 month'],
    rows: got.map((g) => [g.inst.label, g.inst.group, fmtNum(g.last, g.cur), fmtPct(g.d1), fmtPct(g.w1), fmtPct(g.m1)]),
    asOf: new Date(latest || Date.now()).toISOString(),
    sourceName: 'Yahoo Finance market data',
    sourceUrl: 'https://finance.yahoo.com/markets/',
    summary: ranked.length >= 4
      ? `Over the past month the strongest moves were ${best}; the weakest were ${worst}.`
      : '',
  };
}

/** A dataset as a markdown table, with its date. */
export function datasetTable(d: Dataset, sourceId?: string): string {
  const when = new Date(d.asOf).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const head = `| ${d.columns.join(' | ')} |\n|${d.columns.map(() => '---').join('|')}|`;
  const body = d.rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
  return `### ${d.title}\n\n_Live prices as of ${when}${sourceId ? ` [${sourceId}]` : ''}._\n\n${head}\n${body}`;
}
