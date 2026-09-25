import React, { memo, useMemo, useState } from 'react';
import {
  AlertTriangle, BookOpen, Check, CheckCircle2, Clock, Copy, Download, ExternalLink, FileJson,
  FolderOpen, GitBranch, Layers, Search, ShieldCheck, X, XCircle,
} from 'lucide-react';
import type { ResearchPackage } from '../../events';
import './extras.css';
import './dossier.css';

/**
 * The research dossier: everything behind an answer, from the package the
 * research engine wrote. Nothing here is decorative — every number is a
 * field of the package, and a source that could not be read says so.
 *
 *   Overview  what was understood, how much of the question is covered,
 *             conflicts and gaps, and how the run went
 *   Sources   ranked, typed, dated; copies of another source are marked
 *   Evidence  the exact passages the answer was allowed to use
 *   Data      the raw package, to copy or download (research.json)
 */

type Tab = 'overview' | 'sources' | 'evidence' | 'data';

const STATUS: Record<ResearchPackage['coverage'][number]['status'], { label: string; cls: string }> = {
  SUPPORTED: { label: 'Supported', cls: 'ok' },
  PARTIALLY_SUPPORTED: { label: 'Partial', cls: 'part' },
  INSUFFICIENT_EVIDENCE: { label: 'Not established', cls: 'none' },
  CONFLICTED: { label: 'Conflicting', cls: 'conf' },
};

const RETRIEVAL: Record<string, string> = {
  direct: 'Read directly',
  reader: 'Read via reader (blocked or JS page)',
  snippet: 'Search snippet only',
  headline: 'Live headline (news feed)',
  failed: 'Could not be read',
};

export const ResearchDossier = memo(function ResearchDossier({
  pkg, onClose,
}: {
  pkg: ResearchPackage;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>('overview');
  const [copied, setCopied] = useState(false);
  const byId = useMemo(() => new Map(pkg.sources.map((s) => [s.id, s])), [pkg]);

  const read = pkg.sources.filter((s) => s.retrieval === 'direct' || s.retrieval === 'reader' || s.retrieval === 'headline');
  const primary = read.filter((s) => s.primary).length;
  const independent = read.filter((s) => s.independence === 'independent').length;
  const covered = pkg.coverage.filter((c) => c.status === 'SUPPORTED').length;
  const coveragePct = pkg.coverage.length
    ? Math.round((pkg.coverage.reduce((n, c) => n + (c.status === 'SUPPORTED' ? 1 : c.status === 'PARTIALLY_SUPPORTED' || c.status === 'CONFLICTED' ? 0.5 : 0), 0) / pkg.coverage.length) * 100)
    : 0;

  const json = useMemo(() => JSON.stringify(pkg, null, 2), [pkg]);

  const download = () => {
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${pkg.id}.research.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <aside className="rd" aria-label="Research dossier">
      <header className="rd-head">
        <div className="rd-head-top">
          <span className={`rd-mode rd-mode--${pkg.mode}`}>{pkg.mode === 'deep' ? 'Deep research' : 'Quick research'}</span>
          <button type="button" className="rd-x" onClick={onClose} aria-label="Close dossier"><X size={16} /></button>
        </div>
        <h2 className="rd-title">{pkg.plan.core}</h2>
        <div className="rd-stats">
          <span><Clock size={12} /> {(pkg.manifest.elapsedMs / 1000).toFixed(1)}s</span>
          <span><Layers size={12} /> {read.length}/{pkg.manifest.candidates} sources read</span>
          <span><ShieldCheck size={12} /> {primary} primary</span>
          <span><GitBranch size={12} /> {independent} independent</span>
        </div>
        <nav className="rd-tabs" role="tablist">
          {(['overview', 'sources', 'evidence', 'data'] as Tab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>
              {t === 'overview' ? 'Overview' : t === 'sources' ? `Sources ${pkg.sources.length}` : t === 'evidence' ? `Evidence ${pkg.evidence.length}` : 'Data'}
            </button>
          ))}
        </nav>
      </header>

      <div className="rd-body">
        {tab === 'overview' && (
          <>
            <section className="rd-card">
              <div className="rd-cover">
                <div className="rd-ring" style={{ ['--p' as any]: `${coveragePct * 3.6}deg` }}>
                  <span>{coveragePct}%</span>
                </div>
                <div>
                  <div className="rd-h">Evidence coverage</div>
                  <div className="rd-muted">{covered} of {pkg.coverage.length} sub-questions fully supported by two or more independent sources.</div>
                </div>
              </div>
              <ul className="rd-cov">
                {pkg.coverage.map((c) => (
                  <li key={c.id}>
                    <span className={`rd-pill rd-pill--${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span>
                    <span className="rd-cov-q">{c.question}</span>
                    <span className="rd-cov-src">{c.sources.join(' ') || '—'}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rd-card">
              <div className="rd-h">How the question was understood</div>
              <dl className="rd-dl">
                <dt>Intent</dt><dd>{pkg.plan.intent}</dd>
                <dt>Domains</dt><dd>{pkg.plan.sectors.join(', ')}</dd>
                <dt>Jurisdiction</dt><dd>{pkg.plan.jurisdiction ?? 'not specific'}</dd>
                <dt>Time</dt><dd>{pkg.plan.timeRange.label}</dd>
                {pkg.plan.version && (<><dt>Version</dt><dd>{pkg.plan.version}</dd></>)}
                {pkg.plan.siteTargets.length > 0 && (<><dt>Primary targets</dt><dd>{pkg.plan.siteTargets.join(', ')}</dd></>)}
              </dl>
              <div className="rd-h rd-h--sm">Searches run in parallel</div>
              <ul className="rd-queries">
                {pkg.plan.queries.map((q) => (
                  <li key={q.q}><Search size={12} /><span className="rd-q">{q.q}</span><span className="rd-muted">{q.purpose} · {q.hits}</span></li>
                ))}
              </ul>
            </section>

            {pkg.conflicts.length > 0 && (
              <section className="rd-card rd-card--warn">
                <div className="rd-h"><AlertTriangle size={14} /> Possible conflicts</div>
                {pkg.conflicts.map((c) => (
                  <div key={c.id} className="rd-conf">
                    <div className="rd-conf-topic">{c.topic}</div>
                    <div className="rd-conf-vals">
                      {c.values.map((v) => (
                        <span key={v.sourceId + v.value}><b>{v.value}</b> <span className="rd-muted">{v.sourceId} · {byId.get(v.sourceId)?.domain}</span></span>
                      ))}
                    </div>
                    <div className="rd-muted">Possible reasons: {c.possibleReasons.join('; ')}</div>
                  </div>
                ))}
              </section>
            )}

            {pkg.gaps.length > 0 && (
              <section className="rd-card">
                <div className="rd-h">Gaps & limitations</div>
                <ul className="rd-gaps">{pkg.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
              </section>
            )}

            <section className="rd-card">
              <div className="rd-h">Crawl manifest</div>
              <div className="rd-grid">
                <div><b>{pkg.manifest.candidates}</b><span>candidates</span></div>
                <div><b>{pkg.manifest.selected}</b><span>selected</span></div>
                <div><b>{pkg.manifest.retrieved}</b><span>read</span></div>
                <div><b>{pkg.manifest.readerFallbacks}</b><span>via reader</span></div>
                <div><b>{pkg.manifest.failed}</b><span>failed</span></div>
                <div><b>{Object.values(pkg.manifest.skipped).reduce((a, b) => a + b, 0)}</b><span>skipped</span></div>
              </div>
              {Object.keys(pkg.manifest.skipped).length > 0 && (
                <div className="rd-muted rd-skip">
                  Skipped: {Object.entries(pkg.manifest.skipped).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ')}
                </div>
              )}
            </section>
          </>
        )}

        {tab === 'sources' && (
          <ol className="rd-sources">
            {pkg.sources.map((s) => (
              <li key={s.id} className={`rd-src ${s.retrieval === 'failed' ? 'is-failed' : ''}`}>
                <img src={s.favicon} alt="" className="rd-fav" loading="lazy" />
                <div className="rd-src-main">
                  <div className="rd-src-top">
                    <span className="rd-id">{s.id}</span>
                    <a href={s.url} target="_blank" rel="noreferrer" className="rd-src-title">{s.title}</a>
                  </div>
                  <div className="rd-src-meta">
                    <span>{s.domain}</span>
                    <span className={`rd-type ${s.primary ? 'is-primary' : ''}`}>{s.typeLabel}</span>
                    <span className="rd-auth" title="Authority 1–5">{'●'.repeat(s.authority)}<i>{'●'.repeat(5 - s.authority)}</i></span>
                    {s.published && <span>{s.published.slice(0, 10)}</span>}
                    <span className={`rd-prio rd-prio--${s.priority}`}>{s.priority}</span>
                  </div>
                  <div className="rd-src-flags">
                    {s.retrieval === 'failed' ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                    <span>{RETRIEVAL[s.retrieval]}{s.error ? ` — ${s.error}` : ''}</span>
                    {s.derivedFrom && <span className="rd-derived">repeats {s.derivedFrom}</span>}
                  </div>
                </div>
                <a href={s.url} target="_blank" rel="noreferrer" className="rd-open" aria-label="Open source"><ExternalLink size={14} /></a>
              </li>
            ))}
          </ol>
        )}

        {tab === 'evidence' && (
          <div className="rd-evidence">
            {pkg.evidence.map((e) => {
              const s = byId.get(e.sourceId);
              return (
                <blockquote key={e.id} className="rd-ev">
                  <div className="rd-ev-head">
                    <span className="rd-id">{e.id}</span>
                    {s && <img src={s.favicon} alt="" className="rd-fav rd-fav--sm" />}
                    <a href={s?.url} target="_blank" rel="noreferrer">{e.sourceId} · {s?.domain}</a>
                    {e.supports.length > 0 && <span className="rd-muted">supports {e.supports.join(', ')}</span>}
                  </div>
                  <p>{e.text}</p>
                </blockquote>
              );
            })}
            {!pkg.evidence.length && <p className="rd-muted">No passage matched the question closely enough to count as evidence.</p>}
          </div>
        )}

        {tab === 'data' && (
          <section className="rd-card">
            <div className="rd-data-actions">
              <button type="button" className="art-btn" onClick={() => { navigator.clipboard?.writeText(json); setCopied(true); setTimeout(() => setCopied(false), 1400); }}>
                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy JSON'}
              </button>
              <button type="button" className="art-btn" onClick={download}><Download size={13} /> research.json</button>
            </div>
            {pkg.dir && (
              <div className="rd-muted rd-dir"><FolderOpen size={12} /> Full package (report.md, sources, evidence, manifest): {pkg.dir}</div>
            )}
            <pre className="rd-json"><FileJson size={12} /> {json.length > 60_000 ? `${json.slice(0, 60_000)}\n…` : json}</pre>
          </section>
        )}
      </div>

      <footer className="rd-foot"><BookOpen size={12} /> Every claim in the answer cites an [S#] from the Sources tab.</footer>
    </aside>
  );
});

/** The line under a researched answer; opens the dossier. */
export const ResearchChip = memo(function ResearchChip({ pkg, onOpen }: { pkg: ResearchPackage; onOpen: () => void }) {
  const read = pkg.sources.filter((s) => s.retrieval === 'direct' || s.retrieval === 'reader' || s.retrieval === 'headline');
  const primary = read.filter((s) => s.primary).length;
  const favs = [...new Map(read.map((s) => [s.domain, s.favicon])).values()].slice(0, 4);
  return (
    <button type="button" className="rs-chip sk-glass" onClick={onOpen} title="Open the research dossier">
      <span className="rs-favs">{favs.map((f) => <img key={f} src={f} alt="" />)}</span>
      <span className="rs-chip-text">Researched {read.length} sources</span>
      <span className="rs-dot" />
      <span className="rs-chip-sub">{primary} primary · {(pkg.manifest.elapsedMs / 1000).toFixed(1)}s</span>
    </button>
  );
});
