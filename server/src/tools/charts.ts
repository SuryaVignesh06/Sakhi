/**
 * Charts for the documents Sakhi makes.
 *
 * A model asks for one with a fenced block:
 *
 *   ```chart
 *   {"type":"bar","title":"Revenue by quarter","labels":["Q1","Q2","Q3","Q4"],
 *    "series":[{"name":"2025","data":[12,18,22,30]},{"name":"2026","data":[16,21,27,35]}],"unit":"₹ Cr"}
 *   ```
 *
 * One spec feeds every writer: an SVG drawn here for PDF and HTML (and turned
 * into a picture for Word and Excel), and PowerPoint's own editable chart.
 * Tables of numbers can be charted on their own (`chartFromTable`).
 */

export type ChartType = 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'doughnut';

export interface ChartSpec {
  type: ChartType;
  title?: string;
  labels: string[];
  series: { name: string; data: number[] }[];
  /** Shown after values: "%", "₹ Cr", "users". */
  unit?: string;
}

/** Calm, distinct colours that print well. */
export const PALETTE = ['#4F46E5', '#06B6D4', '#EC4899', '#F59E0B', '#10B981', '#8B5CF6', '#EF4444', '#0EA5E9', '#84CC16', '#F97316'];

const num = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? '').replace(/[,₹$€£%\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** Reads a chart block: our own shape, or the Chart.js shape models often write. */
export function parseChart(text: string): ChartSpec | null {
  let j: any;
  try { j = JSON.parse(text.trim()); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const typeRaw = String(j.type ?? 'bar').toLowerCase();
  const type: ChartType =
    typeRaw === 'horizontalbar' || typeRaw === 'hbar' || (typeRaw === 'bar' && j.horizontal) ? 'hbar'
    : (['bar', 'line', 'area', 'pie', 'doughnut'] as const).includes(typeRaw as any) ? (typeRaw as ChartType)
    : typeRaw === 'donut' ? 'doughnut' : typeRaw === 'column' ? 'bar' : 'bar';
  const labels: string[] = (j.labels ?? j.data?.labels ?? []).map((l: unknown) => String(l));
  let series: { name: string; data: number[] }[] = [];
  const raw = j.series ?? j.datasets ?? j.data?.datasets;
  if (Array.isArray(raw)) {
    series = raw.map((s: any, i: number) => ({ name: String(s.name ?? s.label ?? `Series ${i + 1}`), data: (s.data ?? s.values ?? []).map(num) }));
  } else if (Array.isArray(j.data) || Array.isArray(j.values)) {
    series = [{ name: String(j.name ?? j.title ?? 'Value'), data: (j.data ?? j.values).map(num) }];
  }
  series = series.filter((s) => s.data.length);
  if (!labels.length || !series.length) return null;
  return { type, title: j.title ? String(j.title) : undefined, labels: labels.slice(0, 40), series: series.slice(0, 8), unit: j.unit ? String(j.unit) : undefined };
}

/**
 * A chart from a table whose first column names things and whose other
 * columns are numbers — "Quarter | Revenue | Cost". Null when it is not that.
 */
export function chartFromTable(head: string[], rows: string[][], title?: string): ChartSpec | null {
  if (rows.length < 2 || head.length < 2) return null;
  const isNum = (s: string) => /^-?[\d,]+(\.\d+)?%?$/.test(String(s ?? '').replace(/[₹$€£\s]/g, '')) && /\d/.test(String(s));
  const cols = head.map((_, c) => c).filter((c) => c > 0 && rows.every((r) => isNum(r[c] ?? '')));
  if (!cols.length) return null;
  const labels = rows.map((r) => String(r[0] ?? '').replace(/[*_`]/g, ''));
  const series = cols.slice(0, 6).map((c) => ({ name: head[c].replace(/[*_`]/g, ''), data: rows.map((r) => num(r[c])) }));
  const pct = cols.every((c) => rows.every((r) => /%/.test(r[c] ?? '')));
  return { type: rows.length > 8 && series.length === 1 ? 'line' : 'bar', title, labels, series, unit: pct ? '%' : undefined };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 1234 → "1.2K", 0.5 → "0.5". */
export function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${+(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(n / 1e3).toFixed(1)}K`;
  return `${+n.toFixed(a < 10 && a % 1 ? 2 : 1)}`;
}

/** A round top for the axis and a step that divides it evenly. */
function niceScale(min: number, max: number, ticks = 5): { lo: number; hi: number; step: number } {
  if (min === max) { max = min + 1; }
  const span = max - min;
  const raw = span / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

const FONT = `font-family="Segoe UI, Inter, Helvetica, Arial, sans-serif"`;

/** The chart as a standalone SVG, sized for an A4 column. */
export function chartSvg(spec: ChartSpec, W = 720, H = 380): string {
  const title = spec.title ? `<text x="${W / 2}" y="26" text-anchor="middle" ${FONT} font-size="16" font-weight="600" fill="#1d1d1f">${esc(spec.title)}</text>` : '';
  const top = spec.title ? 48 : 18;
  const multi = spec.series.length > 1;
  const unit = spec.unit ? ` ${spec.unit}` : '';
  const fmt = (v: number) => (spec.unit === '%' ? `${compact(v)}%` : compact(v));

  /* ── pie / doughnut ── */
  if (spec.type === 'pie' || spec.type === 'doughnut') {
    const vals = spec.series[0].data.map((v) => Math.max(0, v));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = W * 0.34, cy = top + (H - top) / 2, r = Math.min(W * 0.26, (H - top) / 2 - 12);
    const inner = spec.type === 'doughnut' ? r * 0.58 : 0;
    let a0 = -Math.PI / 2;
    const slices = vals.map((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (rad: number, a: number) => `${cx + rad * Math.cos(a)} ${cy + rad * Math.sin(a)}`;
      const d = vals.length === 1
        ? `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`
        : inner
          ? `M ${p(r, a0)} A ${r} ${r} 0 ${large} 1 ${p(r, a1)} L ${p(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${p(inner, a0)} Z`
          : `M ${cx} ${cy} L ${p(r, a0)} A ${r} ${r} 0 ${large} 1 ${p(r, a1)} Z`;
      const mid = (a0 + a1) / 2;
      const pct = Math.round((v / total) * 100);
      const lr = inner ? (r + inner) / 2 : r * 0.64;
      const label = pct >= 6 ? `<text x="${cx + lr * Math.cos(mid)}" y="${cy + lr * Math.sin(mid) + 4}" text-anchor="middle" ${FONT} font-size="12" font-weight="600" fill="#fff">${pct}%</text>` : '';
      a0 = a1;
      return `<path d="${d}" fill="${PALETTE[i % PALETTE.length]}" stroke="#fff" stroke-width="2"/>${label}`;
    }).join('');
    /* The middle of a doughnut: the total — or, for shares, the biggest one. */
    const top1 = vals.indexOf(Math.max(...vals));
    const [big, small] = spec.unit === '%'
      ? [fmt(vals[top1] ?? 0), spec.labels[top1] ?? '']
      : [fmt(total), `Total${unit}`];
    const center = inner ? `<text x="${cx}" y="${cy - 2}" text-anchor="middle" ${FONT} font-size="20" font-weight="700" fill="#1d1d1f">${esc(big)}</text><text x="${cx}" y="${cy + 16}" text-anchor="middle" ${FONT} font-size="11" fill="#6e6e73">${esc(small)}</text>` : '';
    const legend = spec.labels.map((l, i) => {
      const y = top + 20 + i * 24;
      return `<rect x="${W * 0.66}" y="${y - 10}" width="12" height="12" rx="3" fill="${PALETTE[i % PALETTE.length]}"/>` +
        `<text x="${W * 0.66 + 20}" y="${y}" ${FONT} font-size="12.5" fill="#333">${esc(l)} <tspan fill="#6e6e73">· ${fmt(vals[i] ?? 0)}${unit && spec.unit !== '%' ? esc(unit) : ''}</tspan></text>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${title}${slices}${center}${legend}</svg>`;
  }

  /* ── axes charts ── */
  const all = spec.series.flatMap((s) => s.data);
  const { lo, hi, step } = niceScale(Math.min(0, ...all), Math.max(0, ...all));
  const legendH = multi ? 26 : 0;
  const horizontal = spec.type === 'hbar';
  const maxLabel = Math.max(...spec.labels.map((l) => l.length));
  const left = horizontal ? Math.min(180, 16 + maxLabel * 7) : 56;
  const bottom = horizontal ? 34 : spec.labels.length > 8 || maxLabel > 10 ? 64 : 40;
  const pl = left, pr = W - 20, pt = top + legendH + 6, pb = H - bottom;
  const pw = pr - pl, ph = pb - pt;
  const n = spec.labels.length;
  const out: string[] = [title];

  if (multi) {
    let x = pl;
    spec.series.forEach((s, i) => {
      out.push(`<rect x="${x}" y="${top}" width="12" height="12" rx="3" fill="${PALETTE[i % PALETTE.length]}"/><text x="${x + 18}" y="${top + 10}" ${FONT} font-size="12" fill="#333">${esc(s.name)}</text>`);
      x += 30 + s.name.length * 7;
    });
  }

  const val = (v: number) => (v - lo) / (hi - lo);
  for (let t = lo; t <= hi + step / 2; t += step) {
    if (horizontal) {
      const x = pl + val(t) * pw;
      out.push(`<line x1="${x}" y1="${pt}" x2="${x}" y2="${pb}" stroke="#ececf0"/><text x="${x}" y="${pb + 18}" text-anchor="middle" ${FONT} font-size="11" fill="#6e6e73">${fmt(t)}</text>`);
    } else {
      const y = pb - val(t) * ph;
      out.push(`<line x1="${pl}" y1="${y}" x2="${pr}" y2="${y}" stroke="#ececf0"/><text x="${pl - 8}" y="${y + 4}" text-anchor="end" ${FONT} font-size="11" fill="#6e6e73">${fmt(t)}</text>`);
    }
  }
  const zero = horizontal ? pl + val(0) * pw : pb - val(0) * ph;
  out.push(horizontal
    ? `<line x1="${zero}" y1="${pt}" x2="${zero}" y2="${pb}" stroke="#c7c7cc"/>`
    : `<line x1="${pl}" y1="${zero}" x2="${pr}" y2="${zero}" stroke="#c7c7cc"/>`);

  const band = (horizontal ? ph : pw) / n;
  spec.labels.forEach((l, i) => {
    const c = (i + 0.5) * band;
    const text = esc(l.length > 18 ? `${l.slice(0, 17)}…` : l);
    if (horizontal) out.push(`<text x="${pl - 8}" y="${pt + c + 4}" text-anchor="end" ${FONT} font-size="11.5" fill="#333">${text}</text>`);
    else if (bottom > 40) out.push(`<text transform="translate(${pl + c} ${pb + 14}) rotate(-35)" text-anchor="end" ${FONT} font-size="11" fill="#333">${text}</text>`);
    else out.push(`<text x="${pl + c}" y="${pb + 18}" text-anchor="middle" ${FONT} font-size="11.5" fill="#333">${text}</text>`);
  });

  if (spec.type === 'bar' || horizontal) {
    const k = spec.series.length;
    const groupW = band * 0.72, bw = groupW / k;
    spec.series.forEach((s, si) => s.data.forEach((v, i) => {
      const color = PALETTE[(k === 1 ? 0 : si) % PALETTE.length];
      const a = val(0), b = val(v);
      if (horizontal) {
        const y = pt + i * band + (band - groupW) / 2 + si * bw;
        const x0 = pl + Math.min(a, b) * pw, x1 = pl + Math.max(a, b) * pw;
        out.push(`<rect x="${x0}" y="${y + 1}" width="${Math.max(1, x1 - x0)}" height="${Math.max(2, bw - 3)}" rx="3" fill="${color}"/>`);
        if (k === 1) out.push(`<text x="${x1 + 6}" y="${y + bw / 2 + 3}" ${FONT} font-size="11" fill="#333">${fmt(v)}</text>`);
      } else {
        const x = pl + i * band + (band - groupW) / 2 + si * bw;
        const y0 = pb - Math.max(a, b) * ph, y1 = pb - Math.min(a, b) * ph;
        out.push(`<rect x="${x + 1}" y="${y0}" width="${Math.max(2, bw - 3)}" height="${Math.max(1, y1 - y0)}" rx="4" fill="${color}"/>`);
        if (k === 1 && n <= 12) out.push(`<text x="${x + bw / 2}" y="${y0 - 6}" text-anchor="middle" ${FONT} font-size="11" fill="#333">${fmt(v)}</text>`);
      }
    }));
  } else {
    spec.series.forEach((s, si) => {
      const color = PALETTE[si % PALETTE.length];
      const pts = s.data.map((v, i) => [pl + (i + 0.5) * band, pb - val(v) * ph] as const);
      const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
      if (spec.type === 'area') {
        out.push(`<path d="${line} L ${pts[pts.length - 1][0]} ${zero} L ${pts[0][0]} ${zero} Z" fill="${color}" fill-opacity="0.16"/>`);
      }
      out.push(`<path d="${line}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`);
      if (pts.length <= 24) pts.forEach(([x, y]) => out.push(`<circle cx="${x}" cy="${y}" r="3.6" fill="#fff" stroke="${color}" stroke-width="2"/>`));
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${out.join('')}</svg>`;
}
