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
  PARTIALLY_SUPPORTED: { label: 'Some evidence', cls: 'part' },
  INSUFFICIENT_EVIDENCE: { label: 'More evidence needed', cls: 'none' },
  CONFLICTED: { label: 'Sources disagree', cls: 'conf' },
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
  const tabs: Tab[] = ['overview', 'sources', 'evidence', 'data'];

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
    <aside className="rd" aria-label="Research details">
      <header className="rd-head">
        <div className="rd-head-top">
          <span className={`rd-mode rd-mode--${pkg.mode}`}>{pkg.mode === 'deep' ? 'Deep research' : 'Quick research'}</span>
          <button type="button" className="rd-x" onClick={onClose} aria-label="Close research details"><X size={18} /></button>
        </div>
        <h2 className="rd-title">{pkg.plan.core}</h2>
        <div className="rd-stats">
          <span><BookOpen size={14} /> {read.length} sources read</span>
          <span title="Original research, official documents, or first-hand accounts"><ShieldCheck size={14} /> {primary} original sources</span>
          <span><Clock size={14} /> Completed in {(pkg.manifest.elapsedMs / 1000).toFixed(1)}s</span>
        </div>
        <nav className="rd-tabs" role="tablist" aria-label="Research sections" onKeyDown={e => {
          const current = tabs.indexOf(tab);
          const next = e.key === 'ArrowRight' ? (current + 1) % tabs.length : e.key === 'ArrowLeft' ? (current + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
          if (next < 0) return;
          e.preventDefault(); setTab(tabs[next]);
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}>
          {tabs.map((t) => (
            <button key={t} id={`rd-tab-${t}`} aria-controls="rd-panel" tabIndex={tab === t ? 0 : -1} role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>
              {t === 'overview' ? 'Summary' : t === 'sources' ? `Sources · ${pkg.sources.length}` : t === 'evidence' ? 'Supporting quotes' : 'Export'}
            </button>
          ))}
        </nav>
      </header>

      <div className="rd-body" id="rd-panel" role="tabpanel" aria-labelledby={`rd-tab-${tab}`} tabIndex={0}>
        {tab === 'overview' && (
          <>
            <section className={`rd-verification ${covered === pkg.coverage.length && covered > 0 ? 'is-supported' : ''}`}>
              <ShieldCheck size={22} aria-hidden="true" />
              <div><h3>{covered > 0 ? `${covered} of ${pkg.coverage.length} questions verified` : 'More evidence is needed'}</h3>
                <p>{covered > 0 ? 'Verified questions have support from at least two independent sources.' : 'The sources read did not provide enough independent support to fully verify the questions below. Treat the answer as a starting point.'}</p>
                <span>{independent} independent sources read · {pkg.evidence.length} supporting passages found</span>
              </div>
            </section>
            <section className="rd-card rd-findings">
              <h3 className="rd-h">What we could verify</h3>
              <p className="rd-muted">Open a question to see its evidence and sources.</p>
              <ul className="rd-cov">
                {pkg.coverage.map((c) => (
                  <li key={c.id}>
                    <details className="rd-answer">
                      <summary><span className="rd-cov-q">{c.question}</span><span className={`rd-pill rd-pill--${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span></summary>
                      <p>{c.evidence || 'No supporting passage was recorded for this question.'}</p>
                      {c.sources.length > 0 ? <div className="rd-answer-sources">{c.sources.map(id => {
                        const source = byId.get(id);
                        return source ? <a key={id} href={source.url} target="_blank" rel="noreferrer">{id} · {source.domain}<ExternalLink size={12} /></a> : <span key={id}>{id}</span>;
                      })}</div> : <p className="rd-muted">No sources linked to this question.</p>}
                    </details>
                  </li>
                ))}
              </ul>
              {!pkg.coverage.length && <p className="rd-muted">No question-by-question assessment was recorded. You can still review the sources and supporting quotes.</p>}
            </section>

            <details className="rd-card rd-method">
              <summary>How this research was done</summary>
              <div className="rd-method-content">
              <div className="rd-h">Scope of the search</div>
              <dl className="rd-dl">
                <dt>Intent</dt><dd>{pkg.plan.intent}</dd>
                <dt>Domains</dt><dd>{pkg.plan.sectors.join(', ')}</dd>
                <dt>Jurisdiction</dt><dd>{pkg.plan.jurisdiction ?? 'not specific'}</dd>
                <dt>Time</dt><dd>{pkg.plan.timeRange.label}</dd>
                {pkg.plan.version && (<><dt>Version</dt><dd>{pkg.plan.version}</dd></>)}
                {pkg.plan.siteTargets.length > 0 && (<><dt>Primary targets</dt><dd>{pkg.plan.siteTargets.join(', ')}</dd></>)}
              </dl>
              <div className="rd-h rd-h--sm">Searches used</div>
              <ul className="rd-queries">
                {pkg.plan.queries.map((q) => (
                  <li key={q.q}><Search size={12} /><span className="rd-q">{q.q}</span><span className="rd-muted">{q.purpose} · {q.hits}</span></li>
                ))}
              </ul>
              </div>
            </details>

            {pkg.conflicts.length > 0 && (
              <section className="rd-card rd-card--warn">
                <div className="rd-h"><AlertTriangle size={14} /> Where sources disagree</div>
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
                <div className="rd-h">What is still unclear</div>
                <ul className="rd-gaps">{pkg.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
              </section>
            )}

            <details className="rd-card rd-method">
              <summary>Source collection details</summary>
              <div className="rd-method-content">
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
              </div>
            </details>
          </>
        )}

        {tab === 'sources' && (
          <ol className="rd-sources">
            {!pkg.sources.length && <li className="rd-muted">No sources were saved for this research. Try a more specific question or run a deeper search.</li>}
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

      <footer className="rd-foot"><BookOpen size={14} /> Source labels such as [S1] link the answer to its references.</footer>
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
