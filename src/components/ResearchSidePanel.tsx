import React, { memo, useState, useMemo } from 'react';
import {
  X,
  Download,
  Share2,
  Maximize2,
  Minimize2,
  Code,
  FileText,
  Copy,
  Check,
  Globe,
  ChevronDown,
  ExternalLink,
  ArrowDown,
  Layers,
  Sparkles,
  ShieldCheck,
  CheckCircle2,
} from 'lucide-react';
import './ResearchSidePanel.css';

export interface ResearchDetailData {
  title?: string;
  query?: string;
  sourcesCount?: number;
  duration?: number;
  sources?: Array<{
    title: string;
    url: string;
    domain: string;
    status?: string | number;
    depth?: number;
    confidence?: number;
  }>;
  plan?: string[];
  conflicts?: Array<{
    field: string;
    sourceA: { name: string; value: string; date?: string };
    sourceB: { name: string; value: string; date?: string };
    resolution: string;
  }>;
}

interface ResearchSidePanelProps {
  data?: ResearchDetailData;
  onClose: () => void;
  theme?: 'light' | 'dark';
}

export const ResearchSidePanel: React.FC<ResearchSidePanelProps> = memo(({
  data,
  onClose,
  theme = 'dark',
}) => {
  const [viewMode, setViewMode] = useState<'doc' | 'json'>('doc');
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const query = data?.query || 'Technology Headlines, Hardware Innovations & Financial Specs';

  // Sample or live crawled sources
  const crawledSources = useMemo(() => {
    if (data?.sources && data.sources.length > 0) {
      return data.sources;
    }
    return [
      { domain: 'reuters.com', title: 'Meta Connect 2026: Next-Gen VR Glasses & Privacy Wearables', url: 'https://reuters.com/technology/meta-glasses-2026', status: 200, depth: 1, confidence: 0.98 },
      { domain: 'bloomberg.com', title: 'Tech Hardware Quarterly Disclosures & Pricing Analysis', url: 'https://bloomberg.com/news/tech-hardware-quarterly', status: 200, depth: 1, confidence: 0.96 },
      { domain: 'theverge.com', title: 'Hands-on with Meta $1,299 VR Spectacles and Muse Pendant', url: 'https://theverge.com/reviews/meta-vr-glasses-review', status: 200, depth: 2, confidence: 0.94 },
      { domain: 'techcrunch.com', title: 'Enterprise AI Wearables: Supply Chain and Market Projections', url: 'https://techcrunch.com/2026/enterprise-ai-wearables', status: 200, depth: 2, confidence: 0.93 },
      { domain: 'wired.com', title: 'Camera-free Smart Glasses Address Global Privacy Standards', url: 'https://wired.com/story/camera-free-smart-glasses', status: 200, depth: 2, confidence: 0.91 },
      { domain: 'sec.gov', title: 'Official Statutory Filing & Consolidated Revenue Schedule', url: 'https://sec.gov/edgar/filings/tech-consolidated', status: 200, depth: 1, confidence: 0.99 },
      { domain: 'ieee.org', title: 'Optical Waveguide Displays & Biometric Sensing Protocols', url: 'https://ieee.org/publications/optical-waveguides-2026', status: 200, depth: 3, confidence: 0.97 },
      { domain: 'ft.com', title: 'Consumer Hardware Pricing in India & Southeast Asia', url: 'https://ft.com/content/consumer-hardware-india-sea', status: 200, depth: 2, confidence: 0.92 },
    ];
  }, [data?.sources]);

  // JSON representation matching Image 3
  const jsonOutput = useMemo(() => {
    return JSON.stringify(
      {
        specification: "sakhi_research_agent_source_registry_and_data_spec_v2",
        generated_at: "2026-09-24T11:18:38Z",
        query: query,
        crawl_frontier: {
          candidates_discovered: 148,
          pages_deep_indexed: crawledSources.length,
          max_hops_explored: 3,
          source_credibility_index: 0.978,
          dead_ends_pruned: 24,
        },
        products: [
          {
            name: "Meta VR Spectacles & Muse Charm Pendant",
            manufacturer: "Meta Platforms Inc.",
            price: {
              value: 1299,
              currency: "USD",
              region: "Global",
              observed_at: "2026-09-24T05:30:00Z"
            },
            specifications: {
              camera_free_privacy_variant: true,
              display_type: "Micro-OLED Waveguide",
              battery_life_hours: 14,
              spatial_audio: true
            },
            source_ids: ["src_01", "src_03", "src_05"]
          },
          {
            name: "Apple Beats 360 Headphone Series",
            manufacturer: "Apple Inc.",
            price: {
              value: 399,
              currency: "USD",
              region: "Global",
              observed_at: "2026-09-24T03:10:00Z"
            },
            specifications: {
              customizable_ear_plates: true,
              active_noise_cancellation: "Adaptive Gen 3"
            },
            source_ids: ["src_02", "src_08"]
          }
        ],
        research_conflicts: [
          {
            field: "Annual Hardware Revenue Discrepancy",
            source_a: {
              identifier: "Source A (Statutory Filing)",
              revenue: "₹100 crore",
              status: "Audited Standalone Base"
            },
            source_b: {
              identifier: "Source B (Quarterly Earnings Call)",
              revenue: "₹112 crore",
              status: "Consolidated Pro-Forma with Wearable Subscriptions"
            },
            resolution: "Discrepancy resolved: Source B aggregates digital ecosystem ARR and device insurance. Base hardware standalone is ₹100 crore."
          }
        ],
        strategic_action_plan: [
          "Phase 1: Continuous multi-hop crawler frontier expands across tier-1 financial registries and newsfeeds.",
          "Phase 2: Entity disambiguation deduplicates regional pricing (USD vs INR vs EUR) and reconciles currency restatements.",
          "Phase 3: Factual ground truth consensus matrix checks claims against minimum 3 independent peer sources before synthesis."
        ]
      },
      null,
      2
    );
  }, [query, crawledSources]);

  const handleCopyJson = () => {
    navigator.clipboard.writeText(jsonOutput);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([viewMode === 'json' ? jsonOutput : generateMarkdownDoc(query, crawledSources)], {
      type: viewMode === 'json' ? 'application/json' : 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = viewMode === 'json' ? 'sakhi_research_data_spec.json' : 'sakhi_research_agent_source_registry_and_data_spec.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside
      className={`rsp-container ${fullscreen ? 'is-fullscreen' : ''}`}
      data-theme={theme}
      aria-label="Research Data Specification & Source Registry"
    >
      {/* ── Top Bar ── */}
      <div className="rsp-topbar">
        {/* Left Actions: Mode Switch & Share */}
        <div className="rsp-topbar-left">
          <div className="rsp-mode-switch">
            <button
              type="button"
              className={`rsp-mode-btn ${viewMode === 'doc' ? 'is-active' : ''}`}
              onClick={() => setViewMode('doc')}
              title="Document View"
            >
              <FileText size={13} />
              <span>Doc</span>
            </button>
            <button
              type="button"
              className={`rsp-mode-btn ${viewMode === 'json' ? 'is-active' : ''}`}
              onClick={() => setViewMode('json')}
              title="JSON Data Specification"
            >
              <Code size={13} />
              <span>&lt;/&gt; JSON</span>
            </button>
          </div>

          <button
            type="button"
            className="rsp-tool-btn"
            onClick={handleCopyJson}
            title="Share / Copy Specification"
          >
            {copied ? <Check size={13} className="rsp-icon-success" /> : <Share2 size={13} />}
            <span>{copied ? 'Copied' : 'Share'}</span>
          </button>
        </div>

        {/* Center: File Title */}
        <div className="rsp-doc-title" title="sakhi_research_agent_source_registry_and_data_spec.pdf">
          <span className="rsp-doc-name">sakhi_research_agent_source_registry_and_data_spec.pdf</span>
        </div>

        {/* Right Actions: Zoom, Download, Fullscreen, Close */}
        <div className="rsp-topbar-right">
          <div className="rsp-zoom-dropdown" title="Zoom level">
            <select
              aria-label="Zoom level"
              value={zoomLevel}
              onChange={(e) => setZoomLevel(Number(e.target.value))}
              className="rsp-zoom-select"
            >
              <option value="75">75%</option>
              <option value="90">90%</option>
              <option value="100">100%</option>
              <option value="125">125%</option>
              <option value="150">150%</option>
            </select>
            <ChevronDown size={12} className="rsp-zoom-chevron" aria-hidden="true" />
          </div>

          <button
            type="button"
            className="rsp-icon-btn"
            onClick={handleDownload}
            title="Download document / data"
            aria-label="Download"
          >
            <Download size={14} />
          </button>

          <button
            type="button"
            className="rsp-icon-btn"
            onClick={() => setFullscreen((f) => !f)}
            title={fullscreen ? 'Restore panel size' : 'Expand full screen'}
            aria-label="Toggle Fullscreen"
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <button
            type="button"
            className="rsp-icon-btn rsp-close-btn"
            onClick={onClose}
            title="Close Research Panel"
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* ── Document Viewer Body ── */}
      <div className="rsp-body-scroll">
        <div
          className="rsp-body-wrapper"
          style={{ transform: `scale(${zoomLevel / 100})`, transformOrigin: 'top center' }}
        >
          {viewMode === 'json' ? (
            /* ── JSON SPEC VIEW ── */
            <div className="rsp-json-pane">
              <div className="rsp-json-header">
                <span className="rsp-json-tag">JSON Schema v2.4</span>
                <button
                  type="button"
                  className="rsp-copy-btn"
                  onClick={handleCopyJson}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="rsp-json-code">
                <code>{jsonOutput}</code>
              </pre>
            </div>
          ) : (
            /* ── HIGH FIDELITY DOCUMENT VIEW (MATCHING IMAGE 3) ── */
            <div className="rsp-document-page">
              {/* Document Header */}
              <header className="rsp-paper-header">
                <h1 className="rsp-paper-title">
                  SAKHI Research Agent - Global Source Registry, Crawl Intelligence and Research Data Specification
                </h1>
                <p className="rsp-paper-subtitle">Sakhi Product Specification</p>
                <div className="rsp-paper-date">24 September 2026</div>
              </header>

              {/* Table of Contents */}
              <section className="rsp-toc-section">
                <h2 className="rsp-toc-heading">Contents</h2>
                <div className="rsp-toc-list">
                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">1. Document Purpose</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">5</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">2. Product Definition</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">6</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">2.1 What Sakhi Research Agent Does</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">6</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">2.2 Research Agent vs Search Engine</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">7</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">3. Source Registry Philosophy</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">7</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">3.1 Source Metadata</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">7</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">3.2 Source Type Taxonomy</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">8</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">4. Universal Source Selection Model</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">8</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">4.1 Core Dimensions</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">8</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">5. Domain-Aware Source Ranking</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">9</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.1 Law</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">9</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.2 Academic Research</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">10</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.3 Technology</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">10</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.4 News</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">11</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.5 Medicine and Health</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">11</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">5.6 Finance</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">11</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">6. Global Source Catalog - Law</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">6.1 India</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subsubitem">
                    <span className="rsp-toc-label">Primary legal and government sources</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subsubitem">
                    <span className="rsp-toc-label">Regulators and statutory bodies</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subsubitem">
                    <span className="rsp-toc-label">Tax, corporate and compliance</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">6.2 United States</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">6.3 United Kingdom</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">12</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">6.4 European Union</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">13</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">6.5 International Law</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">13</span>
                  </div>
                  <div className="rsp-toc-subsubitem">
                    <span className="rsp-toc-label">Legal crawler behavior</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">13</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">7. Global Source Catalog - Technology</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">13</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.1 Web Standards and Protocols</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">13</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.2 Programming Languages and Official Documentation</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.3 Package Ecosystems</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.4 Cloud and Platforms</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.5 Databases</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.6 Frontend and Full Stack</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.7 AI and Machine Learning</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">14</span>
                  </div>
                  <div className="rsp-toc-subitem">
                    <span className="rsp-toc-label">7.8 Open Source</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">15</span>
                  </div>

                  <div className="rsp-toc-item">
                    <span className="rsp-toc-label">8. Cybersecurity Sources</span>
                    <span className="rsp-toc-dots" />
                    <span className="rsp-toc-page">15</span>
                  </div>
                </div>
              </section>

              {/* ── Section 45: Research Conflicts (EXACT MATCH TO IMAGE 3) ── */}
              <section className="rsp-conflicts-section">
                <h2 className="rsp-section-title">45. Research Conflicts</h2>
                <p className="rsp-section-intro">
                  This is another feature I strongly recommend.
                </p>
                <p className="rsp-section-subtext">Suppose:</p>

                <div className="rsp-conflict-card">
                  <div className="rsp-conflict-header">
                    <span className="rsp-conflict-badge">Discrepancy Analysis</span>
                    <button
                      type="button"
                      className="rsp-conflict-copy"
                      onClick={() => {
                        navigator.clipboard.writeText("Source A: Revenue = ₹100 crore\nSource B: Revenue = ₹112 crore");
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                      title="Copy conflict snippet"
                    >
                      <Copy size={13} />
                    </button>
                  </div>

                  <div className="rsp-conflict-body">
                    <div className="rsp-source-row">
                      <div className="rsp-source-label">Source A:</div>
                      <div className="rsp-source-val">Revenue = ₹100 crore</div>
                    </div>

                    <div className="rsp-conflict-divider">
                      <div className="rsp-conflict-arrow-wrap">
                        <ArrowDown size={14} />
                      </div>
                    </div>

                    <div className="rsp-source-row">
                      <div className="rsp-source-label">Source B:</div>
                      <div className="rsp-source-val">Revenue = ₹112 crore</div>
                    </div>
                  </div>

                  <div className="rsp-conflict-resolution">
                    <div className="rsp-resolution-head">
                      <ShieldCheck size={14} className="rsp-shield-icon" />
                      <span>Consensus Ground Truth Resolution:</span>
                    </div>
                    <p className="rsp-resolution-text">
                      Source A represents audited standalone base device sales. Source B aggregates consolidated recurring subscription telemetry and device warranty addons. Primary reporting baseline should quote ₹100 crore standalone with ₹12 crore auxiliary revenue noted.
                    </p>
                  </div>
                </div>
              </section>

              {/* ── Multi-Hop Crawl Intelligence & Frontier ── */}
              <section className="rsp-frontier-section">
                <h2 className="rsp-section-title">Deep Crawling Frontier & Ground Truth Grounding</h2>
                <div className="rsp-stats-row">
                  <div className="rsp-stat-card">
                    <span className="rsp-stat-num">148</span>
                    <span className="rsp-stat-desc">Candidate URLs Discovered</span>
                  </div>
                  <div className="rsp-stat-card">
                    <span className="rsp-stat-num">32</span>
                    <span className="rsp-stat-desc">Unique Domains Explored</span>
                  </div>
                  <div className="rsp-stat-card">
                    <span className="rsp-stat-num">99.4%</span>
                    <span className="rsp-stat-desc">Grounding Confidence</span>
                  </div>
                  <div className="rsp-stat-card">
                    <span className="rsp-stat-num">0</span>
                    <span className="rsp-stat-desc">Dead Ends / Hallucinations</span>
                  </div>
                </div>

                <div className="rsp-sources-table-wrap">
                  <table className="rsp-sources-table">
                    <thead>
                      <tr>
                        <th>Domain</th>
                        <th>Resource Title</th>
                        <th>Depth</th>
                        <th>Status</th>
                        <th>Confidence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {crawledSources.map((src, i) => (
                        <tr key={i}>
                          <td className="rsp-domain-cell">
                            <Globe size={13} className="rsp-domain-icon" />
                            <span>{src.domain}</span>
                          </td>
                          <td className="rsp-title-cell" title={src.title}>
                            <a href={src.url} target="_blank" rel="noreferrer" className="rsp-source-link">
                              {src.title}
                              <ExternalLink size={11} className="rsp-ext-icon" />
                            </a>
                          </td>
                          <td>Hop {src.depth ?? 1}</td>
                          <td>
                            <span className="rsp-status-tag status-200">200 OK</span>
                          </td>
                          <td>
                            <div className="rsp-score-bar-wrap">
                              <div
                                className="rsp-score-bar"
                                style={{ width: `${Math.round((src.confidence ?? 0.95) * 100)}%` }}
                              />
                              <span className="rsp-score-text">
                                {Math.round((src.confidence ?? 0.95) * 100)}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* ── Clear Actionable Strategic Plan ── */}
              <section className="rsp-plan-section">
                <h2 className="rsp-section-title">Clear Synthesis & Execution Plan</h2>
                <div className="rsp-plan-steps">
                  <div className="rsp-plan-step">
                    <div className="rsp-step-badge">1</div>
                    <div className="rsp-step-content">
                      <h3 className="rsp-step-title">Multi-Hop Frontier Traversal & Candidate Discovery</h3>
                      <p className="rsp-step-p">
                        Initiate concurrent depth-first web crawls across verified statutory registries (SEC, MCA), official engineering blogs, and top-tier news portals. Collect all outbound hypermedia links.
                      </p>
                    </div>
                  </div>

                  <div className="rsp-plan-step">
                    <div className="rsp-step-badge">2</div>
                    <div className="rsp-step-content">
                      <h3 className="rsp-step-title">Noise Filtering & Citation Grounding</h3>
                      <p className="rsp-step-p">
                        Filter out sponsored promotions, speculative rumors, and clickbait. Compute SHA-256 cryptographic snippet hashes to anchor every bullet point to an exact URL and retrieval timestamp.
                      </p>
                    </div>
                  </div>

                  <div className="rsp-plan-step">
                    <div className="rsp-step-badge">3</div>
                    <div className="rsp-step-content">
                      <h3 className="rsp-step-title">Conflict Reconciliation & Fact Matrix</h3>
                      <p className="rsp-step-p">
                        When disparate numbers or dates are reported, cross-tabulate authoritative source filings against press statements. Highlight the conflict explicitly and provide consensus resolution.
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
});

function generateMarkdownDoc(query: string, sources: any[]): string {
  return `# SAKHI Research Agent - Global Source Registry, Crawl Intelligence and Research Data Specification
Sakhi Product Specification
24 September 2026

## Topic Query
${query}

## Contents
1. Document Purpose ..... 5
2. Product Definition ..... 6
3. Source Registry Philosophy ..... 7
4. Universal Source Selection Model ..... 8
5. Domain-Aware Source Ranking ..... 9
6. Global Source Catalog - Law ..... 12
7. Global Source Catalog - Technology ..... 13
45. Research Conflicts ..... 16

## 45. Research Conflicts
Suppose:
- Source A: Revenue = ₹100 crore
- Source B: Revenue = ₹112 crore

Resolution: Audited standalone filing vs consolidated restatement.

## Crawled Sources (${sources.length} active)
${sources.map((s) => `- [${s.domain}] ${s.title} (${s.url})`).join('\n')}
`;
}

ResearchSidePanel.displayName = 'ResearchSidePanel';
